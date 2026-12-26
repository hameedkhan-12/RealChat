import 'server-only'
import { getEnv } from '@/env'
import { dominantLanguage, VOICE_LANGUAGE_HINTS } from '@/lib/voice-notes'

/**
 * Speech-to-text providers for voice notes. Soniox is the default: it is
 * the cheapest of the accurate Urdu engines and handles Urdu mixed with
 * English. Any OpenAI-compatible `/audio/transcriptions` endpoint (OpenAI,
 * Groq) is the alternative. Audio is deleted from the provider once read.
 */

export type TranscribeInput = { audio: Blob; filename: string; signal?: AbortSignal }
export type TranscribeOutput = { text: string; language?: string; durationMs?: number }

export interface Transcriber {
  readonly name: string
  transcribe(input: TranscribeInput): Promise<TranscribeOutput>
}

export class TranscribeError extends Error {
  constructor(readonly code: 'PROVIDER_REJECTED' | 'PROVIDER_FAILED' | 'TIMEOUT') {
    super(code)
    this.name = 'TranscribeError'
  }
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new TranscribeError('TIMEOUT'))
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new TranscribeError('TIMEOUT'))
      },
      { once: true }
    )
  })

async function json<T>(response: Response): Promise<T> {
  if (!response.ok) {
    await response.body?.cancel()
    throw new TranscribeError(response.status === 400 || response.status === 413 || response.status === 415 ? 'PROVIDER_REJECTED' : 'PROVIDER_FAILED')
  }
  return (await response.json()) as T
}

const SONIOX_API = 'https://api.soniox.com/v1'

/** Soniox async API: upload, create, poll, read, then delete both. */
export function sonioxTranscriber(apiKey: string, model: string, fetchImpl: FetchLike = fetch): Transcriber {
  const auth = { Authorization: `Bearer ${apiKey}` }
  const remove = (path: string) =>
    fetchImpl(`${SONIOX_API}${path}`, { method: 'DELETE', headers: auth }).then(
      (r) => r.body?.cancel(),
      () => undefined
    )

  return {
    name: 'soniox',
    async transcribe({ audio, filename, signal }) {
      const form = new FormData()
      form.append('file', audio, filename)
      const file = await json<{ id: string }>(
        await fetchImpl(`${SONIOX_API}/files`, { method: 'POST', headers: auth, body: form, signal })
      )
      let transcriptionId: string | null = null
      try {
        const created = await json<{ id: string; status: string }>(
          await fetchImpl(`${SONIOX_API}/transcriptions`, {
            method: 'POST',
            headers: { ...auth, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model,
              file_id: file.id,
              language_hints: VOICE_LANGUAGE_HINTS,
              enable_language_identification: true,
            }),
            signal,
          })
        )
        transcriptionId = created.id
        let status = created.status
        let durationMs: number | undefined
        // A voice note finishes in a few seconds; back off gently up to 2 s.
        for (let wait = 400; status === 'queued' || status === 'processing'; wait = Math.min(wait * 1.5, 2000)) {
          await sleep(wait, signal)
          const state = await json<{ status: string; audio_duration_ms?: number | null }>(
            await fetchImpl(`${SONIOX_API}/transcriptions/${transcriptionId}`, { headers: auth, signal })
          )
          status = state.status
          durationMs = state.audio_duration_ms ?? undefined
        }
        if (status !== 'completed') throw new TranscribeError('PROVIDER_REJECTED')
        const transcript = await json<{ text: string; tokens?: Array<{ text?: string; language?: string | null }> }>(
          await fetchImpl(`${SONIOX_API}/transcriptions/${transcriptionId}/transcript`, { headers: auth, signal })
        )
        return { text: transcript.text ?? '', language: dominantLanguage(transcript.tokens ?? []), durationMs }
      } finally {
        // The buyer's voice is personal data: keep no copy at the provider.
        if (transcriptionId) await remove(`/transcriptions/${transcriptionId}`)
        await remove(`/files/${file.id}`)
      }
    },
  }
}

/** OpenAI-compatible `/audio/transcriptions` (OpenAI, Groq and others). */
export function openAiCompatibleTranscriber(
  apiKey: string,
  baseUrl: string,
  model: string,
  fetchImpl: FetchLike = fetch
): Transcriber {
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/audio/transcriptions`
  return {
    name: 'openai-compatible',
    async transcribe({ audio, filename, signal }) {
      const form = new FormData()
      form.append('file', audio, filename)
      form.append('model', model)
      form.append('response_format', 'json')
      const body = await json<{ text?: string; language?: string }>(
        await fetchImpl(endpoint, { method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal })
      )
      return { text: body.text ?? '', language: body.language }
    },
  }
}

/** The configured provider, or null when voice notes stay untranscribed. */
export function getTranscriber(): Transcriber | null {
  const env = getEnv()
  if (env.SONIOX_API_KEY) return sonioxTranscriber(env.SONIOX_API_KEY, env.SONIOX_MODEL)
  if (env.TRANSCRIBE_API_KEY) {
    return openAiCompatibleTranscriber(env.TRANSCRIBE_API_KEY, env.TRANSCRIBE_BASE_URL, env.TRANSCRIBE_MODEL)
  }
  return null
}
