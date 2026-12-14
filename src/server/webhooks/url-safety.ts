import 'server-only'
import dns from 'dns'
import net from 'net'
import { getEnv } from '@/env'

export class WebhookUrlError extends Error {
  constructor(public code: 'WEBHOOK_URL_INVALID' | 'WEBHOOK_URL_NOT_HTTPS' | 'WEBHOOK_URL_PRIVATE') {
    super(code)
  }
}

function allowPrivate(): boolean {
  return getEnv().WEBHOOKS_ALLOW_PRIVATE_URLS === 'true'
}

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0
}

const V4_BLOCKS: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, including cloud metadata
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]

/** Loopback, private, link-local, CGNAT, multicast or reserved. */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip)
    return V4_BLOCKS.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0
      return (n & mask) === (ipv4ToInt(base) & mask)
    })
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase()
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
    if (mapped) return isPrivateAddress(mapped[1])
    return (
      v === '::' ||
      v === '::1' ||
      v.startsWith('fc') ||
      v.startsWith('fd') ||
      /^fe[89ab]/.test(v) ||
      v.startsWith('ff')
    )
  }
  return true
}

/** Shape check when an owner saves an endpoint. */
export function parseWebhookUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new WebhookUrlError('WEBHOOK_URL_INVALID')
  }
  if (url.username || url.password) throw new WebhookUrlError('WEBHOOK_URL_INVALID')
  const insecureOk = allowPrivate()
  if (url.protocol !== 'https:' && !(insecureOk && url.protocol === 'http:')) {
    throw new WebhookUrlError('WEBHOOK_URL_NOT_HTTPS')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!insecureOk && (host === 'localhost' || host.endsWith('.localhost') || (net.isIP(host) && isPrivateAddress(host)))) {
    throw new WebhookUrlError('WEBHOOK_URL_PRIVATE')
  }
  return url
}

/**
 * DNS lookup for the outgoing request that refuses private addresses. Used as
 * the socket's `lookup`, so the address checked is the address connected to
 * (no gap for DNS rebinding between a check and the request).
 */
export const safeLookup: typeof dns.lookup = ((
  hostname: string,
  options: dns.LookupOptions | ((...args: unknown[]) => void),
  callback?: (...args: unknown[]) => void
) => {
  const cb = (typeof options === 'function' ? options : callback)!
  const opts: dns.LookupOptions = typeof options === 'function' ? {} : options
  dns.lookup(hostname, { ...opts, all: true }, (error, addresses) => {
    if (error) return cb(error)
    const list = addresses as dns.LookupAddress[]
    if (!allowPrivate() && list.some((a) => isPrivateAddress(a.address))) {
      return cb(Object.assign(new Error('WEBHOOK_URL_PRIVATE'), { code: 'WEBHOOK_URL_PRIVATE' }))
    }
    if (opts.all) return cb(null, list)
    return cb(null, list[0].address, list[0].family)
  })
}) as typeof dns.lookup
