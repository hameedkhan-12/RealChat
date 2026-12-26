import { NextResponse, after } from 'next/server'
import { getEnv } from '@/env'
import { logger } from '@/lib/logger'
import {
  verifyWebhookSignature,
  verifyWebhookToken,
} from '@/server/communications/whatsapp/whatsapp.provider'
import { logWebhookError, type WhatsAppWebhookPayload } from '@/server/communications/whatsapp/inbound'
import {
  processInboundEvent,
  recordWhatsAppEvent,
} from '@/server/communications/whatsapp/inbound-events'
import { afterInbound } from '@/server/communications/whatsapp/after-inbound'

/** after() needs a request scope; outside one (scripts, tests) run detached. */
function afterResponse(task: () => Promise<void>) {
  try {
    after(task)
  } catch {
    void task()
  }
}

const MAX_BODY_BYTES = 1024 * 1024

/** Meta's one-time callback verification (GET). */
export async function GET(req: Request) {
  const url = new URL(req.url)
  const mode = url.searchParams.get('hub.mode')
  const token = url.searchParams.get('hub.verify_token')
  const challenge = url.searchParams.get('hub.challenge')
  if (mode !== 'subscribe' || !verifyWebhookToken(token, getEnv().WHATSAPP_VERIFY_TOKEN)) {
    return NextResponse.json({ ok: false, error: 'FORBIDDEN' }, { status: 403 })
  }
  return new NextResponse(challenge ?? '', {
    status: 200,
    headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' },
  })
}

/**
 * Official Cloud API event webhook. Signature is verified against the raw body
 * before parsing; domain and contact are resolved only from the configured
 * phone-number id, never from sender-supplied identifiers.
 */
export async function POST(req: Request) {
  const env = getEnv()
  if (!env.WHATSAPP_APP_SECRET) {
    return NextResponse.json({ ok: false, error: 'WHATSAPP_NOT_CONFIGURED' }, { status: 503 })
  }
  const raw = await req.text()
  if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
    return NextResponse.json({ ok: false, error: 'PAYLOAD_TOO_LARGE' }, { status: 413 })
  }
  if (!verifyWebhookSignature(raw, req.headers.get('x-hub-signature-256'), env.WHATSAPP_APP_SECRET)) {
    return NextResponse.json({ ok: false, error: 'INVALID_SIGNATURE' }, { status: 403 })
  }

  let payload: WhatsAppWebhookPayload
  try {
    payload = JSON.parse(raw) as WhatsAppWebhookPayload
  } catch {
    return NextResponse.json({ ok: false, error: 'INVALID_JSON' }, { status: 400 })
  }

  try {
    // Store first: a verified event is never lost, even if processing fails.
    const eventId = await recordWhatsAppEvent(raw, payload, env.WHATSAPP_INBOUND_MODE)
    if (env.WHATSAPP_INBOUND_MODE === 'queue') {
      // Acknowledge fast; the worker processes it (Meta retries on slow 200s).
      return NextResponse.json({ ok: true, queued: true }, { headers: { 'Cache-Control': 'no-store' } })
    }
    const result = await processInboundEvent(eventId)
    const { agentRoomIds = [], voiceMessageIds = [], ...counts } = result ?? {}
    // Transcripts and AI replies take seconds; Meta gets its 200 first.
    if (agentRoomIds.length || voiceMessageIds.length) afterResponse(() => afterInbound({ agentRoomIds, voiceMessageIds }))
    return NextResponse.json({ ok: true, ...counts }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    // No payload data is logged: provider messages can contain personal data.
    logWebhookError(error)
    return NextResponse.json({ ok: false, error: 'PROCESSING_FAILED' }, { status: 500 })
  }
}

// The AI sales agent can take several model calls per message.
export const maxDuration = 60
