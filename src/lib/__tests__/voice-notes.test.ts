import { describe, expect, it } from 'vitest'
import { dominantLanguage, languageName, needsTranscript, transcribedText, TRANSCRIPT_MAX_CHARS } from '@/lib/voice-notes'
import { parseInboundMessage } from '@/lib/whatsapp/content'

const voice = (extra: object = {}) =>
  ({ kind: 'audio', text: '[Voice message]', media: { id: '123456', voice: true }, ...extra }) as const

describe('voice notes', () => {
  it('transcribes inbound audio with a Meta media id and no transcript yet', () => {
    expect(needsTranscript(voice())).toBe(true)
    expect(needsTranscript(voice({ transcript: { status: 'failed', reason: 'TIMEOUT' } }))).toBe(false)
    expect(needsTranscript({ kind: 'audio', text: '[Audio]', media: { link: 'https://x.test/a.ogg' } })).toBe(false)
    expect(needsTranscript({ kind: 'image', text: '[Image]', media: { id: '123' } })).toBe(false)
    expect(needsTranscript(null)).toBe(false)
  })

  it('needs a transcript for what the webhook parser makes of a voice note', () => {
    const parsed = parseInboundMessage({ id: 'w', type: 'audio', audio: { id: '987654321', voice: true } })
    expect(parsed.type === 'message' && needsTranscript(parsed.content)).toBe(true)
  })

  it('keeps the label first and collapses whitespace', () => {
    expect(transcribedText({ media: { voice: true } }, '  plot ki\n price  kya hai ')).toBe('[Voice message] plot ki price kya hai')
    expect(transcribedText({ media: {} }, 'hello')).toBe('[Audio] hello')
    expect(transcribedText({ media: { voice: true } }, '   ')).toBe('[Voice message]')
    expect(transcribedText({}, 'a'.repeat(10_000)).length).toBe('[Audio] '.length + TRANSCRIPT_MAX_CHARS)
  })

  it('picks the language most of the words were in', () => {
    expect(dominantLanguage([{ text: 'مجھے پلاٹ چاہیے', language: 'ur' }, { text: ' DHA', language: 'en' }])).toBe('ur')
    expect(dominantLanguage([{ text: 'x' }])).toBeUndefined()
    expect(languageName('ur')).toBe('Urdu')
    expect(languageName('xx')).toBe('xx')
    expect(languageName(undefined)).toBeUndefined()
  })
})
