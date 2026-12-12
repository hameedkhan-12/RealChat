/**
 * Attribution normalization shared by the widget session route, the touch
 * endpoint and the analytics layer.
 *
 * Privacy boundaries:
 * - only the referrer host (no path, query or credentials) is kept;
 * - only the landing path (no origin, query or fragment) is kept;
 * - click IDs are opaque metadata, never identity;
 * - no IP address or fingerprint is derived or stored.
 */

export const UTM_SOURCE = 'utm_source'
export const UTM_MEDIUM = 'utm_medium'
export const UTM_CAMPAIGN = 'utm_campaign'
export const UTM_CONTENT = 'utm_content'
export const UTM_TERM = 'utm_term'
export const UTM_ID = 'utm_id'

export const UNATTRIBUTED_LABEL = 'Unattributed'
export const DIRECT_LABEL = 'Direct'

export type NormalizedTouch = {
  source: string | null
  medium: string | null
  campaign: string | null
  content: string | null
  term: string | null
  referrer: string | null
  landingPath: string | null
  gclid: string | null
  fbclid: string | null
  at: string | null
}

export type RawTouchInput = {
  pageUrl?: string | null
  utm?: Record<string, unknown> | null
  referrer?: string | null
  gclid?: string | null
  fbclid?: string | null
  at?: Date | string | null
}

function clean(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  // Strip control characters and collapse whitespace before bounding length.
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) return null
  return cleaned.slice(0, max)
}

/** Lowercase token used for source/medium so reports group consistently. */
export function normalizeToken(value: unknown, max = 100): string | null {
  const cleaned = clean(value, max)
  if (!cleaned) return null
  const token = cleaned
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9._-]/g, '')
    .replace(/^-+|-+$/g, '')
  return token.slice(0, max) || null
}

/** Campaign/content/term keep their readable case but are length-bounded. */
export function normalizeLabel(value: unknown, max = 150): string | null {
  return clean(value, max)
}

export function normalizeClickId(value: unknown): string | null {
  const cleaned = clean(value, 200)
  if (!cleaned) return null
  return /^[A-Za-z0-9_.~-]+$/.test(cleaned) ? cleaned : null
}

/** `google.com`, `www.google.com` and `https://google.com/x` all become `google.com`. */
export function normalizeReferrer(value: unknown): string | null {
  const cleaned = clean(value, 500)
  if (!cleaned) return null

  let host: string
  try {
    const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(cleaned)
      ? cleaned
      : `https://${cleaned}`
    host = new URL(candidate).hostname
  } catch {
    return null
  }

  host = host.toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
  if (!host) return null
  // Require a plausible DNS name (or localhost for development). An IP address
  // as referrer is not visitor identification, but it is also not useful.
  const isLocalhost = host === 'localhost'
  if (!isLocalhost && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host)) return null
  return host.slice(0, 200)
}

/** Normalized path only: no origin, query string or fragment. */
export function normalizeLandingPath(value: unknown): string | null {
  const cleaned = clean(value, 500)
  if (!cleaned) return null

  let pathname: string
  try {
    if (cleaned.startsWith('/')) {
      pathname = cleaned.split(/[?#]/, 1)[0]
    } else {
      pathname = new URL(cleaned).pathname
    }
  } catch {
    return null
  }

  if (!pathname) return '/'
  if (!pathname.startsWith('/')) pathname = `/${pathname}`
  pathname = pathname.replace(/\/{2,}/g, '/')
  if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '') || '/'
  return pathname.slice(0, 300)
}

function utmValue(utm: Record<string, unknown> | null | undefined, key: string): string | null {
  if (!utm || typeof utm !== 'object') return null
  return clean(utm[key], 150)
}

/** Hostname of an http(s) page URL, used to suppress same-site self-referrals. */
function pageHost(value: unknown): string | null {
  const cleaned = clean(value, 500)
  if (!cleaned) return null
  try {
    const url = new URL(cleaned)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return null
  }
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return isNaN(date.getTime()) ? null : date.toISOString()
}

/**
 * Build a normalized touch. Missing UTM values do not blank a derived source
 * when a click ID or external referrer is present, and a direct visit (no
 * acquisition data at all) stays empty instead of being mistaken for "direct".
 */
export function buildTouch(input: RawTouchInput): NormalizedTouch {
  const utm = input.utm ?? null
  const gclid = normalizeClickId(input.gclid)
  const fbclid = normalizeClickId(input.fbclid)
  const landingPath = normalizeLandingPath(input.pageUrl)

  // An internal navigation produces a same-site referrer. That is not an
  // acquisition touch and must not be stored as one.
  const rawReferrer = normalizeReferrer(input.referrer)
  const ownHost = pageHost(input.pageUrl)
  const referrer = rawReferrer && ownHost && rawReferrer === ownHost ? null : rawReferrer

  const utmSource = utmValue(utm, UTM_SOURCE)
  const utmMedium = utmValue(utm, UTM_MEDIUM)

  let source = normalizeToken(utmSource)
  let medium = normalizeToken(utmMedium)

  if (!source && gclid) source = 'google'
  if (!source && fbclid) source = 'facebook'
  if (!source && referrer) source = referrer

  if (!medium && gclid) medium = 'cpc'
  if (!medium && fbclid) medium = 'paid_social'
  if (!medium && !utmSource && !gclid && !fbclid && referrer) medium = 'referral'

  return {
    source,
    medium,
    campaign: normalizeLabel(utmValue(utm, UTM_CAMPAIGN)),
    content: normalizeLabel(utmValue(utm, UTM_CONTENT)),
    term: normalizeLabel(utmValue(utm, UTM_TERM)),
    referrer,
    landingPath,
    gclid,
    fbclid,
    at: toIso(input.at),
  }
}

/**
 * A touch only updates the stored last touch when it carries acquisition data.
 * A plain direct revisit (no UTM, click ID, campaign or referrer) must not erase
 * a previously known campaign.
 */
export function hasAcquisitionData(touch: NormalizedTouch): boolean {
  return Boolean(
    touch.source ||
      touch.medium ||
      touch.campaign ||
      touch.content ||
      touch.term ||
      touch.gclid ||
      touch.fbclid
  )
}

export type TouchSourceRoom = {
  pageUrl?: string | null
  utm?: unknown
  referrer?: string | null
  gclid?: string | null
  fbclid?: string | null
  createdAt?: Date | string | null
  lastTouch?: unknown
}

function utmObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** First touch: the values captured when this session/room was created. */
export function firstTouchFromRoom(room: TouchSourceRoom): NormalizedTouch {
  return buildTouch({
    pageUrl: room.pageUrl,
    utm: utmObject(room.utm),
    referrer: room.referrer,
    gclid: room.gclid,
    fbclid: room.fbclid,
    at: room.createdAt,
  })
}

function storedTouch(value: unknown): NormalizedTouch | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const touch: NormalizedTouch = {
    source: normalizeToken(raw.source),
    medium: normalizeToken(raw.medium),
    campaign: normalizeLabel(raw.campaign),
    content: normalizeLabel(raw.content),
    term: normalizeLabel(raw.term),
    referrer: normalizeReferrer(raw.referrer),
    landingPath: normalizeLandingPath(raw.landingPath),
    gclid: normalizeClickId(raw.gclid),
    fbclid: normalizeClickId(raw.fbclid),
    at: toIso(typeof raw.at === 'string' ? raw.at : null),
  }
  return hasAcquisitionData(touch) ? touch : null
}

/** Last touch: the latest meaningful touch on the same restored session. */
export function lastTouchFromRoom(room: TouchSourceRoom): NormalizedTouch {
  return storedTouch(room.lastTouch) ?? firstTouchFromRoom(room)
}

/** Shape persisted in ChatRoom.lastTouch. */
export function serializeTouch(touch: NormalizedTouch): Record<string, string | null> {
  return { ...touch }
}
