import { describe, expect, it } from 'vitest'
import {
  buildTouch,
  hasAcquisitionData,
  firstTouchFromRoom,
  lastTouchFromRoom,
  normalizeLandingPath,
  normalizeReferrer,
  normalizeToken,
} from '@/lib/attribution'

describe('attribution normalization', () => {
  it('keeps only the referrer host', () => {
    expect(normalizeReferrer('https://www.Google.com/search?q=flats')).toBe('google.com')
    expect(normalizeReferrer('news.example.org')).toBe('news.example.org')
    expect(normalizeReferrer('not a url')).toBeNull()
    expect(normalizeReferrer('localhost:3000/page')).toBe('localhost')
  })

  it('keeps only the landing path without query or fragment', () => {
    expect(normalizeLandingPath('https://example.com/pricing?utm_source=google#plans')).toBe(
      '/pricing'
    )
    expect(normalizeLandingPath('/projects//marina/')).toBe('/projects/marina')
    expect(normalizeLandingPath('not a url')).toBeNull()
  })

  it('normalizes source/medium tokens', () => {
    expect(normalizeToken(' Google Ads ')).toBe('google-ads')
    expect(normalizeToken('!!!')).toBeNull()
  })

  it('derives source and medium from click ids without overwriting explicit UTM', () => {
    const google = buildTouch({ gclid: 'abc_123' })
    expect(google.source).toBe('google')
    expect(google.medium).toBe('cpc')

    const facebook = buildTouch({ fbclid: 'fb.1' })
    expect(facebook.source).toBe('facebook')
    expect(facebook.medium).toBe('paid_social')

    const explicit = buildTouch({
      gclid: 'abc',
      utm: { utm_source: 'Newsletter', utm_medium: 'Email' },
    })
    expect(explicit.source).toBe('newsletter')
    expect(explicit.medium).toBe('email')
  })

  it('treats a direct visit as carrying no acquisition data', () => {
    const direct = buildTouch({ pageUrl: 'https://example.com/' })
    expect(hasAcquisitionData(direct)).toBe(false)
    const referral = buildTouch({ referrer: 'https://partner.example.com/post' })
    expect(hasAcquisitionData(referral)).toBe(true)
    expect(referral.source).toBe('partner.example.com')
    expect(referral.medium).toBe('referral')
  })

  it('ignores a same-site self-referrer and still honors a medium-only touch', () => {
    const internal = buildTouch({
      pageUrl: 'https://example.com/pricing',
      referrer: 'https://www.example.com/blog',
    })
    expect(internal.referrer).toBeNull()
    expect(internal.source).toBeNull()
    expect(hasAcquisitionData(internal)).toBe(false)

    const mediumOnly = buildTouch({ utm: { utm_medium: 'email' } })
    expect(mediumOnly.medium).toBe('email')
    expect(hasAcquisitionData(mediumOnly)).toBe(true)
  })
})

describe('first and last touch', () => {
  const room = {
    pageUrl: 'https://example.com/pricing',
    utm: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'Spring' },
    referrer: 'https://ads.example.com/click',
    createdAt: '2026-01-01T10:00:00.000Z',
  }

  it('uses the room capture for first touch', () => {
    const first = firstTouchFromRoom(room)
    expect(first.source).toBe('google')
    expect(first.medium).toBe('cpc')
    expect(first.campaign).toBe('Spring')
    expect(first.landingPath).toBe('/pricing')
    expect(first.at).toBe('2026-01-01T10:00:00.000Z')
  })

  it('falls back to first touch when no later meaningful touch exists', () => {
    expect(lastTouchFromRoom(room).source).toBe('google')
  })

  it('ignores a stored direct touch so a campaign is not erased', () => {
    const last = lastTouchFromRoom({
      ...room,
      lastTouch: { source: null, medium: null, landingPath: '/' },
    })
    expect(last.source).toBe('google')
  })

  it('uses a stored meaningful last touch', () => {
    const last = lastTouchFromRoom({
      ...room,
      lastTouch: {
        source: 'facebook',
        medium: 'paid_social',
        campaign: 'retargeting',
        landingPath: '/',
        at: '2026-02-01T08:00:00.000Z',
      },
    })
    expect(last.source).toBe('facebook')
    expect(last.campaign).toBe('retargeting')
    expect(last.at).toBe('2026-02-01T08:00:00.000Z')
  })
})
