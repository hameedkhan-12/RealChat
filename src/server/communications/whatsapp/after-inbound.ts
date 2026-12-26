import 'server-only'
import type { WebhookResult } from './inbound'
import { transcribeVoiceNotes } from '@/server/voice-notes'
import { replyOnWhatsAppRooms } from '@/server/agent/whatsapp'

/**
 * The slow work after a webhook is stored: voice notes are transcribed
 * first, so the AI agent then answers what the buyer said. Never throws.
 */
export async function afterInbound(result: Pick<WebhookResult, 'agentRoomIds' | 'voiceMessageIds'>): Promise<void> {
  await transcribeVoiceNotes(result.voiceMessageIds ?? [])
  if (result.agentRoomIds.length) await replyOnWhatsAppRooms(result.agentRoomIds)
}
