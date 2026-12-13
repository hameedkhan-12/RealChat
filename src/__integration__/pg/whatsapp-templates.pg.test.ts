import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { POST as webhook } from '@/app/api/webhooks/whatsapp/route'
import { POST as agentMessage } from '@/app/api/agent/message/route'
import { onSaveWhatsAppConfig } from '@/actions/communications'
import {
  onCreateWhatsAppTemplate,
  onListWhatsAppTemplates,
  onSyncWhatsAppTemplates,
} from '@/actions/whatsapp-templates'
import { uid, seedDomain, seedUser, seedDomainMember, seedCustomer, seedRoom, cleanup } from './seed'

const APP_SECRET = 'test-app-secret'
const WA_ID = '14155550122'

function setClerk(clerkId: string | null) {
  vi.mocked(currentUser).mockResolvedValue(clerkId ? ({ id: clerkId } as never) : null)
}

function signed(body: unknown) {
  const raw = JSON.stringify(body)
  const sig = `sha256=${crypto.createHmac('sha256', APP_SECRET).update(raw).digest('hex')}`
  return new Request('http://localhost/api/webhooks/whatsapp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig },
    body: raw,
  })
}

async function setup() {
  const wabaId = String(100000000 + Math.floor(Math.random() * 1e8))
  const domain = await seedDomain()
  const owner = await seedUser({ email: `${uid()}@example.com` })
  await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })
  setClerk(owner.clerkId)
  const saved = await onSaveWhatsAppConfig(domain.id, {
    phoneNumberId: String(Date.now()) + String(Math.floor(Math.random() * 1000)),
    businessAccountId: wabaId,
    displayPhoneNumber: '+14155550100',
    accessToken: 'EAAGk2longlivedtesttoken123456',
  })
  if (!saved.ok) throw new Error(saved.error)
  return { domain, owner, wabaId }
}

const template = (id: string, name: string, status = 'APPROVED', extra: object = {}) => ({
  id,
  name,
  language: 'en_US',
  status,
  category: 'UTILITY',
  components: [{ type: 'BODY', text: 'Hi {{1}}, your visit is on {{2}}.' }],
  ...extra,
})

function templateChange(wabaId: string, field: string, value: object) {
  return { object: 'whatsapp_business_account', entry: [{ id: wabaId, changes: [{ field, value }] }] }
}

describe('WhatsApp templates (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('WHATSAPP_APP_SECRET', APP_SECRET)
    vi.stubEnv('WHATSAPP_VERIFY_TOKEN', 'test-verify-token')
    setClerk(null)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await cleanup()
    await client.$disconnect()
  })

  it('syncs every page from Meta and marks vanished templates deleted', async () => {
    const { domain, wabaId } = await setup()
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url)
        return new URL(url).searchParams.get('after')
          ? Response.json({ data: [template('3', 'visit_moved', 'REJECTED', { rejected_reason: 'INVALID_FORMAT' })] })
          : Response.json({
              data: [template('1', 'visit_reminder', 'APPROVED', { quality_score: { score: 'GREEN' } }), template('2', 'visit_new', 'PENDING')],
              paging: { cursors: { after: 'CUR1' }, next: 'https://graph.facebook.com/next' },
            })
      })
    )
    const first = await onSyncWhatsAppTemplates(domain.id)
    expect(first).toMatchObject({ ok: true, data: { synced: 3 } })
    expect(urls[0]).toContain(`/${wabaId}/message_templates?`)
    expect(new URL(urls[1]).searchParams.get('after')).toBe('CUR1')

    const rows = await client.whatsAppTemplate.findMany({ where: { domainId: domain.id }, orderBy: { metaTemplateId: 'asc' } })
    expect(rows.map((r) => [r.name, r.status, r.qualityScore, r.rejectedReason])).toEqual([
      ['visit_reminder', 'APPROVED', 'GREEN', null],
      ['visit_new', 'PENDING', null, null],
      ['visit_moved', 'REJECTED', null, 'INVALID_FORMAT'],
    ])

    // Agents only see approved templates, with the variables they must fill.
    const listed = await onListWhatsAppTemplates(domain.id)
    expect(listed.ok && listed.data.map((t) => t.name)).toEqual(['visit_reminder'])
    expect(listed.ok && listed.data[0].needs.body).toEqual(['1', '2'])

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [template('1', 'visit_reminder')] })))
    await onSyncWhatsAppTemplates(domain.id)
    const after = await client.whatsAppTemplate.findMany({ where: { domainId: domain.id }, orderBy: { metaTemplateId: 'asc' } })
    expect(after.map((r) => r.status)).toEqual(['APPROVED', 'DELETED', 'DELETED'])
  })

  it('submits new templates and follows their review through webhooks', async () => {
    const { domain, wabaId } = await setup()
    const bodies: any[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string))
        return Response.json({ id: '9001', status: 'PENDING', category: 'UTILITY' })
      })
    )
    const created = await onCreateWhatsAppTemplate(domain.id, {
      name: 'site_visit',
      language: 'en_US',
      category: 'UTILITY',
      components: [{ type: 'BODY', text: 'See you at {{1}}', example: { body_text: [['10 am']] } }],
    })
    expect(created).toMatchObject({ ok: true, data: { status: 'PENDING' } })
    expect(bodies[0]).toMatchObject({ name: 'site_visit', category: 'UTILITY' })
    expect((await onCreateWhatsAppTemplate(domain.id, { name: 'Bad Name', language: 'en', category: 'UTILITY', components: [{}] })).ok).toBe(false)

    const approved = await webhook(
      signed(templateChange(wabaId, 'message_template_status_update', { event: 'APPROVED', message_template_id: 9001, reason: 'NONE' }))
    )
    expect((await approved.json()).templateUpdates).toBe(1)
    await webhook(signed(templateChange(wabaId, 'template_category_update', { message_template_id: 9001, new_category: 'MARKETING' })))
    await webhook(signed(templateChange(wabaId, 'message_template_quality_update', { message_template_id: 9001, new_quality_score: 'YELLOW' })))
    const row = await client.whatsAppTemplate.findFirstOrThrow({ where: { domainId: domain.id, metaTemplateId: '9001' } })
    expect(row).toMatchObject({ status: 'APPROVED', category: 'MARKETING', qualityScore: 'YELLOW', rejectedReason: null })

    await webhook(
      signed(
        templateChange(wabaId, 'message_template_status_update', {
          event: 'REJECTED',
          message_template_id: 9001,
          reason: 'INVALID_FORMAT',
          rejection_info: { reason: 'Variables at the start', recommendation: 'Move them' },
        })
      )
    )
    expect(await client.whatsAppTemplate.findFirstOrThrow({ where: { id: row.id } })).toMatchObject({
      status: 'REJECTED',
      rejectedReason: 'Variables at the start',
    })

    // Another WABA's event never touches this template.
    const other = await webhook(
      signed(templateChange('123456789', 'message_template_status_update', { event: 'DISABLED', message_template_id: 9001 }))
    )
    expect((await other.json()).templateUpdates).toBe(0)
  })

  it('sends approved templates after the 24h window and refuses unapproved ones', async () => {
    const { domain, owner, wabaId } = await setup()
    const customer = await seedCustomer({ domainId: domain.id, phone: `+${WA_ID}` })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'LIVE', assignedToUserId: owner.id })
    await client.chatRoom.update({ where: { id: room.id }, data: { channel: 'WHATSAPP', externalThreadId: WA_ID } })
    await client.chatMessage.create({
      data: { chatRoomId: room.id, message: 'old', senderType: 'VISITOR', createdAt: new Date(Date.now() - 3 * 86_400_000) },
    })
    const make = (metaTemplateId: string, status: string) =>
      client.whatsAppTemplate.create({
        data: {
          domainId: domain.id,
          businessAccountId: wabaId,
          metaTemplateId,
          name: 'visit_reminder',
          language: 'en_US',
          category: 'UTILITY',
          status,
          components: [{ type: 'BODY', text: 'Hi {{1}}, your visit is on {{2}}.' }],
        },
      })
    const approved = await make('11', 'APPROVED')
    const pending = await make('12', 'PENDING')

    const bodies: any[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(init.body as string))
        return Response.json({ messages: [{ id: 'wamid.tpl' }] })
      })
    )
    const send = (templateId: string, body?: Record<string, string>) =>
      agentMessage(
        new Request('http://localhost/api/agent/message', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            domainId: domain.id,
            chatRoomId: room.id,
            whatsapp: { type: 'template', templateId, params: { body } },
          }),
        })
      )
    setClerk(owner.clerkId)

    // Plain text is refused outside the window...
    const text = await agentMessage(
      new Request('http://localhost/api/agent/message', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ domainId: domain.id, chatRoomId: room.id, content: 'Hello again' }),
      })
    )
    expect(text.status).toBe(409)

    // ...a template is not.
    const ok = await send(approved.id, { '1': 'Sara', '2': 'Saturday' })
    expect(ok.status).toBe(200)
    const message = (await ok.json()).message
    expect(bodies.at(-1)).toMatchObject({
      type: 'template',
      template: {
        name: 'visit_reminder',
        language: { code: 'en_US' },
        components: [{ type: 'body', parameters: [{ type: 'text', text: 'Sara' }, { type: 'text', text: 'Saturday' }] }],
      },
    })
    expect(await client.chatMessage.findUniqueOrThrow({ where: { id: message.id } })).toMatchObject({
      kind: 'template',
      message: 'Hi Sara, your visit is on Saturday.',
      deliveryStatus: 'SENT',
    })

    const sentCount = bodies.length
    const missing = await send(approved.id, { '1': 'Sara' })
    expect(missing.status).toBe(400)
    expect(await missing.json()).toMatchObject({ error: 'TEMPLATE_PARAMS_MISSING', missing: ['body.2'] })
    expect((await send(pending.id, { '1': 'a', '2': 'b' })).status).toBe(409)
    expect(bodies).toHaveLength(sentCount)
  })
})
