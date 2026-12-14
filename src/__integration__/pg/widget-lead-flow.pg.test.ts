import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { client } from '@/lib/prisma'
import { POST as session } from '@/app/api/widget/session/route'
import { POST as message } from '@/app/api/widget/message/route'
import { GET as messages } from '@/app/api/widget/messages/route'
import { POST as handoff } from '@/app/api/widget/handoff/route'
import { POST as callback } from '@/app/api/widget/callback/route'
import { uid, seedDomain, seedFlowStep, cleanup } from './seed'

function jsonReq(url: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}
const auth = (token: string) => ({ authorization: `Bearer ${token}`, 'sec-fetch-site': 'same-origin' })
const send = (token: string, body: unknown) => message(jsonReq('http://localhost/api/widget/message', body, auth(token)))

async function visitor(options: { startMenu?: boolean; alwaysOpen?: boolean; offlineMessage?: string } = {}) {
  const domain = await seedDomain({ name: 'Lead Flow Realty', publicKey: uid().replace(/-/g, '') })
  await client.chatBot.create({
    data: {
      domainId: domain.id,
      startMenuEnabled: options.startMenu ?? true,
      offlineMessage: options.offlineMessage ?? null,
    },
  })
  // Working hours decide whether "talk to a person" is answered live.
  await client.domain.update({ where: { id: domain.id }, data: { availabilityConfigured: true, timezone: 'UTC' } })
  if (options.alwaysOpen) {
    await client.availabilityRule.createMany({
      data: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ domainId: domain.id, weekday, startMinute: 0, endMinute: 1440 })),
    })
  }
  await seedFlowStep({ domainId: domain.id, key: 'type', position: 1, type: 'TEXT', prompt: 'House or apartment?' })
  const res = await session(
    jsonReq('http://localhost/api/widget/session', { key: domain.publicKey, idempotencyKey: uid() }, { 'sec-fetch-site': 'same-origin' })
  )
  const json = await res.json()
  return { domain, token: json.sessionToken as string, roomId: json.chatRoomId as string }
}

describe('website lead flow (real PostgreSQL)', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(async () => {
    await cleanup()
  })

  it('opens with the start menu and posts the first question once, however often it is tapped', async () => {
    const { token, roomId } = await visitor()
    const consent = await send(token, { kind: 'CONSENT', accepted: true })
    await expect(consent.json()).resolves.toMatchObject({ ok: true, startMenu: true, currentStep: null })
    expect(await client.chatMessage.count({ where: { chatRoomId: roomId } })).toBe(0)

    const [a, b] = await Promise.all([send(token, { kind: 'START_FLOW' }), send(token, { kind: 'START_FLOW' })])
    expect([a.status, b.status]).toEqual([200, 200])
    const bodies = [await a.json(), await b.json()]
    for (const body of bodies) expect(body.currentStep).toMatchObject({ key: 'type' })
    expect(await client.chatMessage.count({ where: { chatRoomId: roomId, kind: 'FLOW_PROMPT' } })).toBe(1)

    // A later tap returns the step without posting it again.
    const again = await send(token, { kind: 'START_FLOW' })
    await expect(again.json()).resolves.toMatchObject({ currentStep: { key: 'type' }, messages: [] })
    expect(await client.chatMessage.count({ where: { chatRoomId: roomId, kind: 'FLOW_PROMPT' } })).toBe(1)

    const restored = await messages(new Request('http://localhost/api/widget/messages', { headers: auth(token) }))
    await expect(restored.json()).resolves.toMatchObject({ currentStepKey: 'type', flowCompleted: false })
  })

  it('starts the questions on consent when the start menu is off', async () => {
    const { token } = await visitor({ startMenu: false })
    const consent = await send(token, { kind: 'CONSENT', accepted: true })
    const body = await consent.json()
    expect(body.startMenu).toBeUndefined()
    expect(body.currentStep).toMatchObject({ key: 'type' })
  })

  it('refuses START_FLOW before consent', async () => {
    const { token } = await visitor()
    const res = await send(token, { kind: 'START_FLOW' })
    expect(res.status).toBe(403)
  })

  it('answers "talk to a person" live during working hours', async () => {
    const { token } = await visitor({ alwaysOpen: true })
    await send(token, { kind: 'CONSENT', accepted: true })
    const res = await handoff(jsonReq('http://localhost/api/widget/handoff', {}, auth(token)))
    await expect(res.json()).resolves.toMatchObject({ ok: true, status: 'WAITING_AGENT', offline: false, offlineMessage: null })
  })

  it('offers a callback out of hours and turns it into a lead', async () => {
    const { domain, token, roomId } = await visitor({ offlineMessage: 'We open at 10 AM.' })
    await send(token, { kind: 'CONSENT', accepted: true })
    const res = await handoff(jsonReq('http://localhost/api/widget/handoff', {}, auth(token)))
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      status: 'WAITING_AGENT',
      offline: true,
      offlineMessage: 'We open at 10 AM.',
      hasPhone: false,
    })

    const bad = await callback(jsonReq('http://localhost/api/widget/callback', { phone: 'call me' }, auth(token)))
    expect(bad.status).toBe(400)

    const ok = await callback(
      jsonReq('http://localhost/api/widget/callback', { name: 'Ayesha', phone: '+92 300 1234567' }, auth(token))
    )
    expect(ok.status).toBe(200)
    await expect(ok.json()).resolves.toMatchObject({ ok: true, messages: [{ senderType: 'BOT' }] })

    const room = await client.chatRoom.findUniqueOrThrow({ where: { id: roomId }, include: { customer: true } })
    // Numbers are stored normalised.
    expect(room.customer).toMatchObject({ name: 'Ayesha', phone: '+923001234567' })
    const lead = await client.lead.findUniqueOrThrow({ where: { roomId } })
    expect(lead.domainId).toBe(domain.id)
    const note = await client.leadActivity.findFirstOrThrow({ where: { leadId: lead.id, type: 'NOTE_ADDED' } })
    expect(note.metadata).toMatchObject({ callbackRequested: true, phone: '+923001234567' })
    expect(await client.chatMessage.count({ where: { chatRoomId: roomId, kind: 'CALLBACK_CONFIRMED' } })).toBe(1)
  })
})
