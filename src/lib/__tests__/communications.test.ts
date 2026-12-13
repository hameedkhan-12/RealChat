import { describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'
import {
  COMMUNICATION_RETRY_DELAYS_MS,
  MAX_DELIVERY_ATTEMPTS,
  isFinalAttempt,
  maskRecipient,
  normalizeBsuid,
  normalizeWhatsAppId,
  whatsAppRecipient,
  retryDelayMs,
  sanitizeProviderError,
  whatsappTemplateFor,
} from '@/lib/communications'
import { escapeHtml, renderEmailLayout } from '@/server/communications/templates/email-layout'
import {
  buildLeadCreatedEmail,
  buildLeadCreatedWhatsAppParameters,
} from '@/server/communications/templates/lead-created'
import { buildVisitorConfirmationEmail } from '@/server/communications/templates/visitor-confirmation'
import { classifyMailError } from '@/server/communications/email/email.provider'
import {
  buildMessagePayload,
  classifyWhatsAppError,
  sendWhatsApp,
  verifyWebhookSignature,
  verifyWebhookToken,
} from '@/server/communications/whatsapp/whatsapp.provider'

describe('communication primitives', () => {
  it('uses bounded, increasing retry intervals', () => {
    expect(COMMUNICATION_RETRY_DELAYS_MS).toEqual([60_000, 300_000, 900_000, 3_600_000])
    expect(retryDelayMs(1)).toBe(60_000)
    expect(retryDelayMs(2)).toBe(300_000)
    expect(retryDelayMs(99)).toBe(3_600_000)
    expect(isFinalAttempt(MAX_DELIVERY_ATTEMPTS)).toBe(true)
    expect(isFinalAttempt(MAX_DELIVERY_ATTEMPTS - 1)).toBe(false)
  })

  it('normalizes only plausible WhatsApp ids', () => {
    expect(normalizeWhatsAppId('+1 (415) 555-0100')).toBe('14155550100')
    expect(normalizeWhatsAppId('123')).toBeNull()
    expect(normalizeWhatsAppId('not-a-phone')).toBeNull()
  })

  it('recognises BSUIDs and picks the matching send field', () => {
    expect(normalizeBsuid('US.13491208655302741918')).toBe('US.13491208655302741918')
    expect(normalizeBsuid('US.ENT.11815799212886844830')).toBe('US.ENT.11815799212886844830')
    expect(normalizeBsuid('us.123')).toBeNull()
    expect(normalizeBsuid('14155550100')).toBeNull()
    expect(normalizeBsuid('US.12 34')).toBeNull()
    // A short BSUID's digits would pass as a phone number: BSUID must win.
    expect(whatsAppRecipient('PK.1234567890')).toEqual({ recipient: 'PK.1234567890' })
    expect(whatsAppRecipient('+1 415 555 0100')).toEqual({ to: '14155550100' })
    expect(whatsAppRecipient('nope')).toBeNull()
  })

  it('masks recipients and sanitizes provider errors', () => {
    expect(maskRecipient('sales@example.com')).toBe('sa***@example.com')
    expect(maskRecipient('+14155550100')).toBe('********0100')
    const error = sanitizeProviderError(
      'request to https://graph.facebook.com/v21.0/x?access_token=secret failed with Bearer abcdef123456'
    )
    expect(error).not.toContain('secret')
    expect(error).not.toContain('abcdef123456')
    expect(error).not.toContain('https://')
  })

  it('maps event types to approved template names', () => {
    expect(whatsappTemplateFor('LEAD_CREATED')?.name).toBe('lead_alert')
    expect(whatsappTemplateFor('LEAD_ASSIGNED')?.name).toBe('lead_assigned')
    expect(whatsappTemplateFor('FOLLOW_UP_REMINDER')?.name).toBe('follow_up_reminder')
    expect(whatsappTemplateFor('VISITOR_CONFIRMATION')?.name).toBe('visitor_confirmation')
    expect(whatsappTemplateFor('HANDOFF_REQUESTED')).toBeNull()
  })
})

describe('email templates', () => {
  const company = {
    name: 'Skyline Realty',
    timezone: 'UTC',
    dashboardBaseUrl: 'https://app.example.com',
  }

  it('escapes customer-controlled HTML', () => {
    const email = buildLeadCreatedEmail({
      company,
      leadId: 'lead-1',
      customer: {
        name: '<script>alert(1)</script>',
        email: 'visitor@example.com',
        phone: '+14155550100',
      },
      projectName: 'Marina <Towers>',
      budget: '500k',
      requirements: ['Property: <b>villa</b>'],
      capturedAt: new Date('2026-12-06T10:00:00Z'),
    })
    expect(email.html).not.toContain('<script>')
    expect(email.html).toContain('&lt;script&gt;')
    expect(email.html).toContain('https://app.example.com/leads/lead-1')
    expect(email.text).toContain('Customer: <script>alert(1)</script>')
    expect(buildLeadCreatedWhatsAppParameters({
      company,
      leadId: 'lead-1',
      customer: { name: 'Jane', email: null, phone: null },
      projectName: 'Marina',
      budget: null,
      requirements: [],
      capturedAt: new Date(),
    })).toHaveLength(4)
  })

  it('keeps internal notes out of visitor confirmations', () => {
    const email = buildVisitorConfirmationEmail({
      company,
      customerName: 'Jane',
      projectName: 'Marina',
    })
    expect(email.html).not.toContain('dashboard')
    expect(email.text).not.toContain('budget')
    expect(escapeHtml(`a & b <c> "d" 'e'`)).toBe('a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#39;')
    const layout = renderEmailLayout({ companyName: 'C', heading: 'Hi' })
    expect(layout.html).toContain('width=device-width')
  })
})

describe('provider failure classification', () => {
  it('treats invalid recipients and auth failures as permanent', () => {
    expect(classifyMailError({ code: 'EENVELOPE' })).toMatchObject({ retryable: false })
    expect(classifyMailError({ code: 'EAUTH' })).toMatchObject({
      retryable: false,
      alertOperator: true,
    })
    expect(classifyMailError({ responseCode: 550 })).toMatchObject({ retryable: false })
  })

  it('retries transient SMTP and Meta errors', () => {
    expect(classifyMailError({ code: 'ETIMEDOUT' })).toMatchObject({ retryable: true })
    expect(classifyMailError({ responseCode: 451 })).toMatchObject({ retryable: true })
    expect(classifyWhatsAppError(500, null)).toMatchObject({ retryable: true })
    expect(classifyWhatsAppError(400, { error: { code: 131056 } })).toMatchObject({ retryable: true })
    expect(classifyWhatsAppError(400, { error: { code: 132001 } })).toMatchObject({ retryable: false })
    expect(classifyWhatsAppError(401, { error: { code: 190 } })).toMatchObject({
      retryable: false,
      alertOperator: true,
    })
  })
})

describe('WhatsApp Cloud API adapter', () => {
  const credentials = {
    phoneNumberId: '123456789',
    accessToken: 'test-token',
    graphVersion: 'v21.0',
  }

  it('verifies webhook signatures and verification tokens in constant time', () => {
    const secret = 'app-secret'
    const body = '{"object":"whatsapp_business_account"}'
    const signature = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`
    expect(verifyWebhookSignature(body, signature, secret)).toBe(true)
    expect(verifyWebhookSignature(body, 'sha256=deadbeef', secret)).toBe(false)
    expect(verifyWebhookSignature(body, signature, undefined)).toBe(false)
    expect(verifyWebhookToken('abc', 'abc')).toBe(true)
    expect(verifyWebhookToken('abc', 'abd')).toBe(false)
  })

  it('sends approved templates and records the provider message id', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] }), { status: 200 })
    )
    const result = await sendWhatsApp(
      credentials,
      {
        to: '+14155550100',
        template: { name: 'lead_alert', languageCode: 'en', parameters: ['Jane', 'Marina', '500k', '+14155550100'] },
      },
      fetchImpl as never
    )
    expect(result).toEqual({ status: 'ACCEPTED', providerMessageId: 'wamid.1' })
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    const payload = JSON.parse(init.body as string)
    expect(payload.template.name).toBe('lead_alert')
    expect(payload.template.components[0].parameters).toHaveLength(4)
    expect((init.headers as Record<string, string>).Authorization).toContain('Bearer test-token')
  })

  it('sends to a BSUID through recipient, never to', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ messages: [{ id: 'wamid.2' }] }), { status: 200 })
    )
    await sendWhatsApp(credentials, { recipient: 'US.13491208655302741918', text: 'hi' }, fetchImpl as never)
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    const payload = JSON.parse(init.body as string)
    expect(payload.recipient).toBe('US.13491208655302741918')
    expect(payload).not.toHaveProperty('to')
  })

  it('builds interactive, media, reaction and quoted payloads', () => {
    const base = { to: '14155550100' }
    const interactive = buildMessagePayload({
      ...base,
      interactive: { kind: 'buttons', body: 'Pick', buttons: [{ id: 'a', title: 'A' }] },
      contextMessageId: 'wamid.q',
    })
    expect(interactive).toMatchObject({
      ok: true,
      payload: { type: 'interactive', context: { message_id: 'wamid.q' }, interactive: { type: 'button' } },
    })
    expect(
      buildMessagePayload({ ...base, media: { kind: 'audio', link: 'https://cdn.example.com/a.ogg', caption: 'x', filename: 'a.ogg' } })
    ).toEqual({
      ok: true,
      payload: {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: '14155550100',
        type: 'audio',
        audio: { link: 'https://cdn.example.com/a.ogg' },
      },
    })
    expect(
      buildMessagePayload({ ...base, media: { kind: 'document', link: 'https://cdn.example.com/b.pdf', caption: 'Plan', filename: 'b.pdf' } })
    ).toMatchObject({ payload: { document: { link: 'https://cdn.example.com/b.pdf', caption: 'Plan', filename: 'b.pdf' } } })
    expect(buildMessagePayload({ ...base, media: { kind: 'image', link: 'http://insecure.example.com/x.jpg' } })).toEqual({
      ok: false,
      error: 'MEDIA_LINK_NOT_HTTPS',
    })
    const reaction = buildMessagePayload({ ...base, reaction: { messageId: 'wamid.t', emoji: '👍' }, contextMessageId: 'wamid.q' })
    expect(reaction).toMatchObject({ payload: { type: 'reaction', reaction: { message_id: 'wamid.t', emoji: '👍' } } })
    expect((reaction as { payload: object }).payload).not.toHaveProperty('context')
    expect(buildMessagePayload({ ...base, text: 'a', media: { kind: 'image', link: 'https://x.example.com/i.png' } })).toEqual({
      ok: false,
      error: 'MULTIPLE_MESSAGE_CONTENTS',
    })
    expect(buildMessagePayload({ ...base, template: { name: 'hello_world', languageCode: 'en_US', parameters: [] } })).toMatchObject({
      payload: { template: { name: 'hello_world', language: { code: 'en_US' } } },
    })
  })

  it('refuses a send with neither or both recipient fields', async () => {
    const fetchImpl = vi.fn()
    expect(await sendWhatsApp(credentials, { text: 'hi' }, fetchImpl as never)).toMatchObject({
      status: 'FAILED',
      error: 'INVALID_RECIPIENT',
    })
    expect(
      await sendWhatsApp(credentials, { to: '14155550100', recipient: 'US.1', text: 'hi' }, fetchImpl as never)
    ).toMatchObject({ status: 'FAILED', error: 'INVALID_RECIPIENT' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('does not claim acceptance when the provider only returns 2xx', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    const result = await sendWhatsApp(
      credentials,
      { to: '14155550100', text: 'hello' },
      fetchImpl as never
    )
    expect(result.status).toBe('FAILED')
  })
})
