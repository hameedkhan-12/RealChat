import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getEnv } from '@/env'

vi.mock('@/env', () => ({
  getEnv: vi.fn(),
}))

import { aiProvider } from '@/server/ai'

const originalFetch = global.fetch
const originalLog = console.log
const originalError = console.error
const logCalls: string[] = []

beforeEach(() => {
  vi.clearAllMocks()
  logCalls.length = 0
  console.log = (...args: unknown[]) => logCalls.push(args.join(' '))
  console.error = (...args: unknown[]) => logCalls.push(args.join(' '))
})

afterEach(() => {
  global.fetch = originalFetch
  console.log = originalLog
  console.error = originalError
})

describe('aiProvider', () => {
  it('returns fallback when provider not configured - no PII in logs', async () => {
    vi.mocked(getEnv).mockReturnValue({} as any)
    const result = await aiProvider.answerFromKnowledge({
      question: 'sensitive visitor question with PII john@example.com',
      knowledge: [],
      locale: 'en',
    })
    expect(result.canAnswer).toBe(false)
    expect(result.answer).toContain('team member')
    const logText = logCalls.join(' ')
    expect(logText).not.toContain('john@example.com')
    expect(logText).not.toContain('sensitive visitor question')
  })

  it('returns structured answer when provider configured and responds', async () => {
    vi.mocked(getEnv).mockReturnValue({
      AI_API_KEY: 'test-key',
      AI_BASE_URL: 'https://api.example.com/v1',
      AI_MODEL: 'test-model',
    } as any)
    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            choices: [{ message: { content: JSON.stringify({ answer: 'We have villas.', canAnswer: true, usedKnowledgeIds: [], abstainReason: null }) } }],
          }),
      }) as any
    )

    const result = await aiProvider.answerFromKnowledge({
      question: 'Any villas?',
      knowledge: [{ title: 'Villas', content: 'We have villas available.' }],
      locale: 'en',
    })
    expect(result.answer).toBe('We have villas.')
    expect(result.canAnswer).toBe(true)
  })

  it('returns fallback when provider returns invalid JSON', async () => {
    vi.mocked(getEnv).mockReturnValue({
      AI_API_KEY: 'test-key',
      AI_BASE_URL: 'https://api.example.com/v1',
      AI_MODEL: 'test-model',
    } as any)
    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ choices: [{ message: { content: 'not json' } }] }),
      }) as any
    )

    const result = await aiProvider.answerFromKnowledge({
      question: 'Any villas?',
      knowledge: [{ title: 'Villas', content: 'We have villas available.' }],
      locale: 'en',
    })
    expect(result.canAnswer).toBe(false)
  })

  it('succeeds on the second attempt after the first fails', async () => {
    vi.mocked(getEnv).mockReturnValue({
      AI_API_KEY: 'test-key',
      AI_BASE_URL: 'https://api.example.com/v1',
      AI_MODEL: 'test-model',
    } as any)
    let calls = 0
    global.fetch = vi.fn(() => {
      calls++
      if (calls === 1) return Promise.reject(new Error('network down'))
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            choices: [{ message: { content: JSON.stringify({ answer: 'Recovered.', canAnswer: true, usedKnowledgeIds: [], abstainReason: null }) } }],
          }),
      }) as any
    }) as any

    const result = await aiProvider.answerFromKnowledge({
      question: 'Any villas?',
      knowledge: [{ title: 'Villas', content: 'We have villas available.' }],
      locale: 'en',
    })
    expect(result.answer).toBe('Recovered.')
    expect(result.canAnswer).toBe(true)
    expect(calls).toBe(2)
  })

  it('returns INVALID_OUTPUT when the provider returns valid JSON with the wrong shape', async () => {
    vi.mocked(getEnv).mockReturnValue({
      AI_API_KEY: 'test-key',
      AI_BASE_URL: 'https://api.example.com/v1',
      AI_MODEL: 'test-model',
    } as any)
    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ choices: [{ message: { content: JSON.stringify({ foo: 'bar' }) } }] }),
      }) as any
    ) as any

    const result = await aiProvider.answerFromKnowledge({
      question: 'Any villas?',
      knowledge: [{ title: 'Villas', content: 'We have villas available.' }],
      locale: 'en',
    })
    expect(result.canAnswer).toBe(false)
    expect(result.abstainReason).toBe('INVALID_OUTPUT')
  })

  it('returns a fallback when the total deadline expires', async () => {
    vi.useFakeTimers()
    vi.mocked(getEnv).mockReturnValue({
      AI_API_KEY: 'test-key',
      AI_BASE_URL: 'https://api.example.com/v1',
      AI_MODEL: 'test-model',
    } as any)
    // fetch never resolves until aborted; the per-attempt abort + total deadline must terminate.
    global.fetch = vi.fn((_url, opts) => new Promise((_resolve, reject) => {
      const signal = (opts as any)?.signal
      if (signal) {
        signal.addEventListener('abort', () => reject(new Error('AbortError')))
      }
    })) as any

    const promise = aiProvider.answerFromKnowledge({
      question: 'Any villas?',
      knowledge: [{ title: 'Villas', content: 'We have villas available.' }],
      locale: 'en',
    })

    // Advance past the total deadline (25s) plus retry delays.
    await vi.advanceTimersByTimeAsync(26000)
    const result = await promise
    expect(result.canAnswer).toBe(false)
    expect(result.abstainReason).toBe('PROVIDER_ERROR')

    vi.useRealTimers()
  })

  it('returns fallback on provider network error', async () => {
    vi.mocked(getEnv).mockReturnValue({
      AI_API_KEY: 'test-key',
      AI_BASE_URL: 'https://api.example.com/v1',
      AI_MODEL: 'test-model',
    } as any)
    global.fetch = vi.fn(() => Promise.reject(new Error('network down'))) as any

    const result = await aiProvider.answerFromKnowledge({
      question: 'Any villas?',
      knowledge: [],
      locale: 'en',
    })
    expect(result.canAnswer).toBe(false)
  })

  it('passes AbortController signal to fetch', async () => {
    vi.mocked(getEnv).mockReturnValue({
      AI_API_KEY: 'test-key',
      AI_BASE_URL: 'https://api.example.com/v1',
      AI_MODEL: 'test-model',
    } as any)
    let capturedSignal: AbortSignal | undefined
    global.fetch = vi.fn((url, opts) => {
      capturedSignal = (opts as any)?.signal
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            choices: [{ message: { content: JSON.stringify({ answer: 'answer', canAnswer: true, usedKnowledgeIds: [], abstainReason: null }) } }],
          }),
      }) as any
    })

    await aiProvider.answerFromKnowledge({
      question: 'Any villas?',
      knowledge: [{ title: 'Villas', content: 'We have villas available.' }],
      locale: 'en',
    })
    expect(capturedSignal).toBeDefined()
    expect(typeof capturedSignal?.aborted).toBe('boolean')
  })
})
