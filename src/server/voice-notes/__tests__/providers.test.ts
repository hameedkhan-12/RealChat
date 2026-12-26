import { describe, expect, it, vi } from 'vitest'
import { openAiCompatibleTranscriber, sonioxTranscriber, TranscribeError } from '../providers'

const audio = new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/ogg' })
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

describe('voice note providers', () => {
  it('Soniox: polls until done, returns the text and language, and deletes both copies', async () => {
    const calls: string[] = []
    let polls = 0
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push(`${init.method ?? 'GET'} ${url}`)
      expect((init.headers as Record<string, string>).Authorization).toBe('Bearer key')
      if (url.endsWith('/files')) return json({ id: 'f1' }, 201)
      if (url.endsWith('/transcriptions')) return json({ id: 't1', status: 'queued' }, 201)
      if (url.endsWith('/transcriptions/t1') && !init.method) return json({ status: ++polls < 2 ? 'processing' : 'completed', audio_duration_ms: 3000 })
      if (url.endsWith('/transcript')) return json({ text: 'DHA mein ghar', tokens: [{ text: 'DHA', language: 'en' }, { text: ' mein ghar', language: 'ur' }] })
      return new Response(null, { status: 204 })
    })
    const result = await sonioxTranscriber('key', 'stt-async-v6', fetchImpl).transcribe({ audio, filename: 'n.ogg' })
    expect(result).toEqual({ text: 'DHA mein ghar', language: 'ur', durationMs: 3000 })
    expect(polls).toBe(2)
    expect(calls.slice(-2)).toEqual([
      'DELETE https://api.soniox.com/v1/transcriptions/t1',
      'DELETE https://api.soniox.com/v1/files/f1',
    ])
  })

  it('Soniox: a failed transcription is an error and the upload is still deleted', async () => {
    const calls: string[] = []
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push(`${init.method ?? 'GET'} ${url}`)
      if (url.endsWith('/files')) return json({ id: 'f2' }, 201)
      if (url.endsWith('/transcriptions')) return json({ error: 'bad' }, 400)
      return new Response(null, { status: 204 })
    })
    await expect(sonioxTranscriber('key', 'm', fetchImpl).transcribe({ audio, filename: 'n.ogg' })).rejects.toEqual(
      new TranscribeError('PROVIDER_REJECTED')
    )
    expect(calls.at(-1)).toBe('DELETE https://api.soniox.com/v1/files/f2')
  })

  it('Soniox: stops polling when the time budget runs out', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/files')) return json({ id: 'f3' }, 201)
      if (url.endsWith('/transcriptions')) return json({ id: 't3', status: 'queued' }, 201)
      if (url.endsWith('/transcriptions/t3')) return json({ status: 'processing' })
      return new Response(null, { status: 204 })
    })
    const pending = sonioxTranscriber('key', 'm', fetchImpl).transcribe({ audio, filename: 'n.ogg', signal: AbortSignal.timeout(50) })
    await expect(pending).rejects.toEqual(new TranscribeError('TIMEOUT'))
  })

  it('OpenAI-compatible: posts the file and model as a form', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('https://api.groq.com/openai/v1/audio/transcriptions')
      const form = init.body as FormData
      expect(form.get('model')).toBe('whisper-large-v3')
      expect(form.get('file')).toBeInstanceOf(Blob)
      return json({ text: 'salam', language: 'ur' })
    })
    const t = openAiCompatibleTranscriber('key', 'https://api.groq.com/openai/v1/', 'whisper-large-v3', fetchImpl)
    expect(await t.transcribe({ audio, filename: 'n.ogg' })).toEqual({ text: 'salam', language: 'ur' })
  })
})
