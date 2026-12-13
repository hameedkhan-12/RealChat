import 'server-only'
import { getEnv } from '@/env'

/**
 * Inbound WhatsApp media: resolve a media id to Meta's short-lived CDN URL,
 * then stream it with the tenant's token. Only Meta media hosts are ever
 * contacted (the URL comes from Meta, but redirects are re-validated), and
 * the body is capped so a proxy request cannot exhaust memory.
 *
 * Adapted from ArnasDon/wacrm (MIT), see THIRD_PARTY_NOTICES.md.
 */

const MEDIA_ID = /^\d{1,32}$/
const MEDIA_HOST_SUFFIXES = ['.fbsbx.com', '.fbcdn.net', '.whatsapp.net']
const REDIRECTS = new Set([301, 302, 303, 307, 308])
const MAX_REDIRECTS = 3
const HEADERS_TIMEOUT_MS = 30_000
const STREAM_TIMEOUT_MS = 5 * 60_000
/** Meta's own ceiling for any media type. */
export const MEDIA_MAX_BYTES = 100 * 1024 * 1024

export class MediaError extends Error {
  constructor(readonly code: 'INVALID_MEDIA_ID' | 'MEDIA_LOOKUP_FAILED' | 'MEDIA_HOST_REJECTED' | 'MEDIA_DOWNLOAD_FAILED' | 'MEDIA_TOO_LARGE') {
    super(code)
    this.name = 'MediaError'
  }
}

type FetchLike = (url: string | URL, init: RequestInit) => Promise<Response>

export const isMetaMediaId = (value: string) => MEDIA_ID.test(value)

export function parseMetaMediaUrl(raw: string, base?: string): URL {
  let url: URL
  try {
    url = new URL(raw, base)
  } catch {
    throw new MediaError('MEDIA_HOST_REJECTED')
  }
  const host = url.hostname.toLowerCase()
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !MEDIA_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    throw new MediaError('MEDIA_HOST_REJECTED')
  }
  return url
}

export async function getMediaInfo(
  mediaId: string,
  credentials: { accessToken: string; graphVersion?: string },
  fetchImpl: FetchLike = fetch
): Promise<{ url: string; mimeType: string; fileSize: number | null }> {
  if (!isMetaMediaId(mediaId)) throw new MediaError('INVALID_MEDIA_ID')
  const version = credentials.graphVersion || getEnv().WHATSAPP_GRAPH_VERSION
  const response = await fetchImpl(`https://graph.facebook.com/${version}/${mediaId}`, {
    headers: { Authorization: `Bearer ${credentials.accessToken}` },
    cache: 'no-store',
    signal: AbortSignal.timeout(HEADERS_TIMEOUT_MS),
  })
  const body = (await response.json().catch(() => null)) as
    | { url?: string; mime_type?: string; file_size?: number | string }
    | null
  if (!response.ok || !body?.url) throw new MediaError('MEDIA_LOOKUP_FAILED')
  const size = Number(body.file_size)
  return {
    url: body.url,
    mimeType: body.mime_type || 'application/octet-stream',
    fileSize: Number.isFinite(size) && size >= 0 ? size : null,
  }
}

function capBytes(maxBytes: number) {
  let total = 0
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      total += chunk.byteLength
      if (total > maxBytes) controller.error(new MediaError('MEDIA_TOO_LARGE'))
      else controller.enqueue(chunk)
    },
  })
}

export async function openMediaStream(
  downloadUrl: string,
  accessToken: string,
  options: { maxBytes?: number; fetchImpl?: FetchLike } = {}
): Promise<{ stream: ReadableStream<Uint8Array>; contentType: string; contentLength: number | null }> {
  const { maxBytes = MEDIA_MAX_BYTES, fetchImpl = fetch } = options
  const signal = AbortSignal.timeout(STREAM_TIMEOUT_MS)
  let url = parseMetaMediaUrl(downloadUrl)
  let response: Response
  for (let hops = 0; ; hops++) {
    response = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'manual',
      cache: 'no-store',
      signal,
    })
    if (!REDIRECTS.has(response.status)) break
    const location = response.headers.get('location')
    await response.body?.cancel()
    if (!location || hops >= MAX_REDIRECTS) throw new MediaError('MEDIA_DOWNLOAD_FAILED')
    url = parseMetaMediaUrl(location, url.toString())
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new MediaError('MEDIA_DOWNLOAD_FAILED')
  }
  const header = response.headers.get('content-length')
  const declared = header && /^\d+$/.test(header) ? Number(header) : null
  if (declared !== null && declared > maxBytes) {
    await response.body?.cancel()
    throw new MediaError('MEDIA_TOO_LARGE')
  }
  const body = response.body ?? new ReadableStream<Uint8Array>({ start: (c) => c.close() })
  return {
    stream: body.pipeThrough(capBytes(maxBytes)),
    contentType: response.headers.get('content-type') || 'application/octet-stream',
    contentLength: response.headers.has('content-encoding') ? null : declared,
  }
}
