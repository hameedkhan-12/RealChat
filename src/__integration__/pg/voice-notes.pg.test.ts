import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { POST } from '@/app/api/webhooks/whatsapp/route'
import { onSaveWhatsAppConfig } from '@/actions/communications'
import { resetEnvCacheForTests } from '@/env'
import { setAgentProviderForTests } from '@/server/agent/run'
import type { AgentSessionInput } from '@/server/agent/provider'
import { transcribeVoiceNote } from '@/server/voice-notes'
import { sonioxTranscriber } from '@/server/voice-notes/providers'
import { uid, seedDomain, seedUser, seedDomainMember, cleanup } from './seed'

const PHONE_ID = '223456789012345'
const WA_ID = '923001234567'
const APP_SECRET = 'test-app-secret'
const VERIFY_TOKEN = 'test-verify-token'
const MEDIA_ID = '1234567890123'
const SPOKEN = 'مجھے بحریہ ٹاؤن میں پانچ مرلہ پلاٹ چاہیے'

async function setup(agentOn: boolean) {
  const domain = await seedDomain()
  const user = await seedUser({ email: `${uid()}@example.com` })
  await seedDomainMember({ domainId: domain.id, userId: user.id, role: 'OWNER' })
  vi.mocked(currentUser).mockResolvedValue({ id: user.clerkId } as any)
  const saved = await onSaveWhatsAppConfig(domain.id, {
    phoneNumberId: PHONE_ID,
    businessAccountId: '987654321',
    displayPhoneNumber: '+14155550100',
    accessToken: 'EAAGvoicetesttokenvalue123456',
  })
  if (!saved.ok) throw new Error(saved.error)
  if (agentOn) await client.chatBot.create({ data: { domainId: domain.id, aiAgentEnabled: true } })
  return domain
}

function voicePayload(messageId: string) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: PHONE_ID },
              contacts: [{ wa_id: WA_ID, profile: { name: 'Imran' } }],
              messages: [
                {
                  id: messageId,
                  from: WA_ID,
                  type: 'audio',
                  audio: { id: MEDIA_ID, mime_type: 'audio/ogg; codecs=opus', voice: true },
                },
              ],
            },
          },
        ],
      },
    ],
  }
}

function signed(body: string) {
  const sig = `sha256=${crypto.createHmac('sha256', APP_SECRET).update(body).digest('hex')}`
  return new Request('http://localhost/api/webhooks/whatsapp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig },
    body,
  })
}

/** Meta media, Soniox and the WhatsApp send, all answered locally. */
function fakeNetwork(opts: { sonioxFails?: boolean } = {}) {
  const calls: string[] = []
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${url}`)
    const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
    if (url.includes(`graph.facebook.com/v25.0/${MEDIA_ID}`)) {
      return ok({ url: 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1', mime_type: 'audio/ogg', file_size: 4 })
    }
    if (url.startsWith('https://lookaside.fbsbx.com/')) {
      return new Response(new Uint8Array([79, 103, 103, 83]), { status: 200, headers: { 'content-type': 'audio/ogg' } })
    }
    if (url === 'https://api.soniox.com/v1/files' && method === 'POST') {
      return opts.sonioxFails ? new Response('down', { status: 503 }) : ok({ id: 'file-1' }, 201)
    }
    if (url === 'https://api.soniox.com/v1/transcriptions' && method === 'POST') {
      const body = JSON.parse(String(init?.body))
      expect(body).toMatchObject({ model: 'stt-async-v6', file_id: 'file-1', enable_language_identification: true })
      expect(body.language_hints).toContain('ur')
      return ok({ id: 'tr-1', status: 'queued' }, 201)
    }
    if (url === 'https://api.soniox.com/v1/transcriptions/tr-1') return ok({ status: 'completed', audio_duration_ms: 4200 })
    if (url === 'https://api.soniox.com/v1/transcriptions/tr-1/transcript') {
      return ok({ id: 'tr-1', text: ` ${SPOKEN} `, tokens: [{ text: SPOKEN, language: 'ur' }] })
    }
    if (method === 'DELETE' && url.startsWith('https://api.soniox.com/')) return new Response(null, { status: 204 })
    if (url.includes(`/${PHONE_ID}/messages`)) return ok({ messages: [{ id: `wamid.ai.${calls.length}` }] })
    throw new Error(`unexpected fetch ${method} ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return calls
}

function fakeAgent() {
  const seen: AgentSessionInput[] = []
  setAgentProviderForTests({
    name: 'fake',
    model: 'fake-model',
    start: (input) => {
      seen.push(input)
      return {
        next: async () => ({
          stop: 'end' as const,
          text: 'Ji bilkul, Bahria Town mein 5 marla plots dekh lete hain.',
          toolCalls: [],
          usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
          model: 'fake-model',
        }),
      }
    },
  })
  return seen
}

describe('WhatsApp voice notes (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('WHATSAPP_APP_SECRET', APP_SECRET)
    vi.stubEnv('WHATSAPP_VERIFY_TOKEN', VERIFY_TOKEN)
    vi.stubEnv('SONIOX_API_KEY', 'soniox-test-key')
    resetEnvCacheForTests()
  })

  afterEach(async () => {
    setAgentProviderForTests(undefined)
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    resetEnvCacheForTests()
    await cleanup()
    await client.$disconnect()
  })

  it('transcribes a voice note before the agent answers, then deletes the audio at Soniox', async () => {
    const domain = await setup(true)
    const calls = fakeNetwork()
    const seen = fakeAgent()

    const res = await POST(signed(JSON.stringify(voicePayload('wamid.voice.1'))))
    expect(res.status).toBe(200)
    const room = await client.chatRoom.findFirstOrThrow({ where: { domainId: domain.id, channel: 'WHATSAPP' } })

    await vi.waitFor(async () => {
      expect(await client.chatMessage.count({ where: { chatRoomId: room.id, kind: 'AI_AGENT' } })).toBe(1)
    })

    const note = await client.chatMessage.findFirstOrThrow({ where: { chatRoomId: room.id, senderType: 'VISITOR' } })
    expect(note.message).toBe(`[Voice message] ${SPOKEN}`)
    const content = (note.metadata as any).content
    expect(content.text).toBe(note.message)
    expect(content.transcript).toEqual({ status: 'done', text: SPOKEN, language: 'ur', provider: 'soniox', durationMs: 4200 })

    // The agent read the words, not a bare "[Voice message]".
    expect(seen).toHaveLength(1)
    expect(seen[0].transcript.at(-1)).toEqual({ role: 'user', text: `[Voice message] ${SPOKEN}` })
    expect(seen[0].system).toContain('[Voice message]')

    expect(calls).toContain('DELETE https://api.soniox.com/v1/transcriptions/tr-1')
    expect(calls).toContain('DELETE https://api.soniox.com/v1/files/file-1')

    // A retried job leaves the stored transcript alone.
    expect(await transcribeVoiceNote(note.id, sonioxTranscriber('k', 'stt-async-v6'))).toBe('skipped')
  })

  it('marks a failed transcription and still lets the agent answer', async () => {
    const domain = await setup(true)
    fakeNetwork({ sonioxFails: true })
    const seen = fakeAgent()

    await POST(signed(JSON.stringify(voicePayload('wamid.voice.2'))))
    const room = await client.chatRoom.findFirstOrThrow({ where: { domainId: domain.id, channel: 'WHATSAPP' } })
    await vi.waitFor(async () => {
      expect(await client.chatMessage.count({ where: { chatRoomId: room.id, kind: 'AI_AGENT' } })).toBe(1)
    })

    const note = await client.chatMessage.findFirstOrThrow({ where: { chatRoomId: room.id, senderType: 'VISITOR' } })
    expect(note.message).toBe('[Voice message]')
    expect((note.metadata as any).content.transcript).toEqual({ status: 'failed', reason: 'PROVIDER_FAILED', provider: 'soniox' })
    expect(seen[0].transcript.at(-1)?.text).toBe('[Voice message]')
  })

  it('transcribes for the team when no agent is on, and does nothing without a key', async () => {
    const domain = await setup(false)
    fakeNetwork()
    await POST(signed(JSON.stringify(voicePayload('wamid.voice.3'))))
    const room = await client.chatRoom.findFirstOrThrow({ where: { domainId: domain.id, channel: 'WHATSAPP' } })
    await vi.waitFor(async () => {
      const note = await client.chatMessage.findFirstOrThrow({ where: { chatRoomId: room.id } })
      expect(note.message).toBe(`[Voice message] ${SPOKEN}`)
    })
    expect(await client.chatMessage.count({ where: { chatRoomId: room.id, kind: 'AI_AGENT' } })).toBe(0)

    vi.stubEnv('SONIOX_API_KEY', '')
    resetEnvCacheForTests()
    const calls = fakeNetwork()
    await POST(signed(JSON.stringify(voicePayload('wamid.voice.4'))))
    const second = await client.chatMessage.findFirstOrThrow({ where: { chatRoomId: room.id, idempotencyKey: 'wa-in:wamid.voice.4' } })
    expect(second.message).toBe('[Voice message]')
    expect((second.metadata as any).content.transcript).toBeUndefined()
    expect(calls).toEqual([])
  })
})
