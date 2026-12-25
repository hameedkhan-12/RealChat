import { describe, expect, it, vi } from 'vitest'

vi.mock('@/env', () => ({ getEnv: () => ({ WHATSAPP_GRAPH_VERSION: 'v25.0' }) }))
vi.mock('@/lib/prisma', () => ({ client: {} }))

import {
  fbcFrom,
  normalizeEmailForMeta,
  normalizePhoneForMeta,
  postMetaEvents,
  sha256,
  userDataFor,
} from '@/server/meta-conversions'

const TOKEN = 't'.repeat(32)

describe('normalizePhoneForMeta', () => {
  it('turns Pakistani local and international forms into 92…', () => {
    expect(normalizePhoneForMeta('0300-1234567')).toBe('923001234567')
    expect(normalizePhoneForMeta('+92 300 1234567')).toBe('923001234567')
    expect(normalizePhoneForMeta('0092 300 1234567')).toBe('923001234567')
    expect(normalizePhoneForMeta('3001234567')).toBe('923001234567')
  })
  it('keeps other countries and rejects junk', () => {
    expect(normalizePhoneForMeta('+971 50 123 4567')).toBe('971501234567')
    expect(normalizePhoneForMeta('12345')).toBeNull()
    expect(normalizePhoneForMeta('')).toBeNull()
    expect(normalizePhoneForMeta(null)).toBeNull()
  })
})

describe('normalizeEmailForMeta', () => {
  it('trims and lowercases valid addresses only', () => {
    expect(normalizeEmailForMeta('  Ali@Example.COM ')).toBe('ali@example.com')
    expect(normalizeEmailForMeta('not an email')).toBeNull()
  })
})

describe('fbcFrom', () => {
  it('builds fb.1.<ms>.<fbclid>', () => {
    expect(fbcFrom('IwAR123', new Date(1_700_000_000_000))).toBe('fb.1.1700000000000.IwAR123')
    expect(fbcFrom('  ', new Date())).toBeNull()
  })
})

describe('userDataFor', () => {
  const base = { customerId: 'c1', email: null, phone: null, fbclid: null, roomCreatedAt: new Date(0) }
  it('returns null when Meta has nothing to match on', () => {
    expect(userDataFor(base)).toBeNull()
  })
  it('hashes contact details and never includes them raw', () => {
    const data = userDataFor({ ...base, email: 'Ali@Example.com', phone: '03001234567' })!
    expect(data.em).toEqual([sha256('ali@example.com')])
    expect(data.ph).toEqual([sha256('923001234567')])
    expect(data.country).toEqual([sha256('pk')])
    expect(data.external_id).toEqual([sha256('c1')])
    expect(JSON.stringify(data)).not.toContain('ali@example.com')
    expect(JSON.stringify(data)).not.toContain('3001234567')
  })
  it('matches on an ad click alone', () => {
    expect(userDataFor({ ...base, fbclid: 'abc' })).toMatchObject({ fbc: 'fb.1.0.abc' })
  })
})

describe('postMetaEvents', () => {
  const event = {
    event_name: 'Lead',
    event_time: 1,
    event_id: 'e1',
    action_source: 'chat' as const,
    user_data: { external_id: ['x'] },
  }

  it('posts form data to the pixel endpoint with the test code', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ events_received: 1 }), { status: 200 }))
    const res = await postMetaEvents({ pixelId: '123456', accessToken: TOKEN, testEventCode: 'TEST1' }, [event], fetchImpl as never)
    expect(res).toEqual({ ok: true, received: 1 })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://graph.facebook.com/v25.0/123456/events')
    const body = init.body as URLSearchParams
    expect(JSON.parse(body.get('data')!)).toEqual([event])
    expect(body.get('access_token')).toBe(TOKEN)
    expect(body.get('test_event_code')).toBe('TEST1')
  })

  it('flags a bad token as an auth error', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ error: { message: 'Invalid OAuth access token', code: 190 } }), { status: 400 })
    )
    const res = await postMetaEvents({ pixelId: '123456', accessToken: TOKEN }, [event], fetchImpl as never)
    expect(res).toEqual({ ok: false, error: 'Invalid OAuth access token', authError: true })
  })

  it('reports network failures without throwing', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('socket hang up')
    })
    const res = await postMetaEvents({ pixelId: '123456', accessToken: TOKEN }, [event], fetchImpl as never)
    expect(res).toEqual({ ok: false, error: 'socket hang up', authError: false })
  })
})
