import 'server-only'
import { client } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { audioLabel, needsTranscript, transcribedText, VOICE_MAX_BYTES } from '@/lib/voice-notes'
import type { MessageContent, VoiceTranscript } from '@/lib/whatsapp/content'
import { publishMessageUpdated } from '@/server/conversation-ownership'
import { getRoomWhatsAppCredentials } from '@/server/communications/whatsapp/whatsapp.service'
import { getMediaInfo, MediaError, openMediaStream } from '@/server/communications/whatsapp/media'
import { getTranscriber, TranscribeError, type Transcriber } from './providers'

/** Download plus transcription, kept inside the webhook's 60 s budget so the
 *  agent still has time to answer. */
const TRANSCRIBE_TIMEOUT_MS = 35_000

const EXTENSIONS: Record<string, string> = {
  'audio/ogg': 'ogg',
  'audio/opus': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/amr': 'amr',
  'audio/wav': 'wav',
  'audio/webm': 'webm',
}

function filenameFor(mimeType: string): string {
  return `voice-note.${EXTENSIONS[mimeType.split(';')[0].trim().toLowerCase()] ?? 'ogg'}`
}

function failureReason(error: unknown): string {
  if (error instanceof MediaError) return error.code === 'MEDIA_TOO_LARGE' ? 'TOO_LONG' : 'DOWNLOAD_FAILED'
  if (error instanceof TranscribeError) return error.code
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return 'TIMEOUT'
  return 'FAILED'
}

/**
 * Stores the result on the message, once: the WHERE clause skips a message
 * that already has a transcript, so a retried job never overwrites one.
 * A finished transcript also becomes the message text the agent reads.
 */
async function saveTranscript(messageId: string, transcript: VoiceTranscript, text: string | null): Promise<boolean> {
  const value = JSON.stringify(transcript)
  const count = text
    ? await client.$executeRaw`
        UPDATE "ChatMessage"
        SET message = ${text},
            metadata = jsonb_set(jsonb_set(metadata, '{content,transcript}', ${value}::jsonb), '{content,text}', to_jsonb(${text}::text)),
            "updatedAt" = now()
        WHERE id = ${messageId}::uuid AND metadata #> '{content,transcript}' IS NULL`
    : await client.$executeRaw`
        UPDATE "ChatMessage"
        SET metadata = jsonb_set(metadata, '{content,transcript}', ${value}::jsonb), "updatedAt" = now()
        WHERE id = ${messageId}::uuid AND metadata #> '{content,transcript}' IS NULL`
  return count > 0
}

export type VoiceNoteOutcome = 'transcribed' | 'failed' | 'skipped'

/** Transcribes one inbound voice note. Never throws. */
export async function transcribeVoiceNote(messageId: string, transcriber: Transcriber | null = getTranscriber()): Promise<VoiceNoteOutcome> {
  if (!transcriber) return 'skipped'
  const message = await client.chatMessage.findFirst({
    where: { id: messageId, senderType: 'VISITOR', chatRoom: { channel: 'WHATSAPP' } },
    select: { id: true, chatRoomId: true, metadata: true, chatRoom: { select: { domainId: true } } },
  })
  const content = (message?.metadata as { content?: MessageContent } | null)?.content
  if (!message || !content || !needsTranscript(content)) return 'skipped'
  const { domainId } = message.chatRoom

  let transcript: VoiceTranscript
  let text: string | null = null
  try {
    const credentials = await getRoomWhatsAppCredentials(message.chatRoomId, domainId)
    if (!credentials) return 'skipped'
    const signal = AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS)
    const info = await getMediaInfo(content.media!.id!, credentials)
    if (info.fileSize !== null && info.fileSize > VOICE_MAX_BYTES) throw new MediaError('MEDIA_TOO_LARGE')
    const media = await openMediaStream(info.url, credentials.accessToken, { maxBytes: VOICE_MAX_BYTES })
    const mimeType = content.media?.mimeType || media.contentType || info.mimeType
    const audio = new Blob([await new Response(media.stream).arrayBuffer()], { type: mimeType.split(';')[0] })
    const result = await transcriber.transcribe({ audio, filename: filenameFor(mimeType), signal })
    const spoken = result.text.trim()
    if (spoken) {
      text = transcribedText(content, spoken)
      transcript = {
        status: 'done',
        text: text.slice(audioLabel(content).length).trim(),
        language: result.language,
        provider: transcriber.name,
        durationMs: result.durationMs,
      }
    } else {
      transcript = { status: 'failed', reason: 'NO_SPEECH', provider: transcriber.name }
    }
  } catch (error) {
    transcript = { status: 'failed', reason: failureReason(error), provider: transcriber.name }
    logger.warn('voice note transcription failed', { messageId, reason: transcript.reason })
  }

  if (!(await saveTranscript(message.id, transcript, text))) return 'skipped'
  await publishMessageUpdated(message.chatRoomId, message.id, domainId).catch(() => undefined)
  return transcript.status === 'done' ? 'transcribed' : 'failed'
}

/**
 * Transcribes the voice notes of one webhook, side by side. Runs before the
 * agent replies, so the agent answers what the buyer said, not "[Voice
 * message]". Never throws.
 */
export async function transcribeVoiceNotes(messageIds: readonly string[]): Promise<void> {
  if (!messageIds.length) return
  const transcriber = getTranscriber()
  if (!transcriber) return
  await Promise.all(
    [...new Set(messageIds)].map((id) =>
      transcribeVoiceNote(id, transcriber).catch((error) => {
        logger.error('voice note transcription crashed', {
          messageId: id,
          error: error instanceof Error ? error.message : String(error),
        })
      })
    )
  )
}
