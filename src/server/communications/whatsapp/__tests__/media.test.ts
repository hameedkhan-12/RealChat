import { describe, expect, it, vi } from 'vitest'
import {
  getMediaInfo,
  isMetaMediaId,
  MediaError,
  openMediaStream,
  parseMetaMediaUrl,
} from '@/server/communications/whatsapp/media'

const creds = { accessToken: 'tok', graphVersion: 'v25.0' }

async function readAll(stream: ReadableStream<Uint8Array>) {
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

describe('WhatsApp media', () => {
  it('accepts only numeric media ids and plain https Meta hosts', () => {
    expect(isMetaMediaId('1234567890')).toBe(true)
    expect(isMetaMediaId('12a')).toBe(false)
    expect(parseMetaMediaUrl('https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1').hostname).toBe(
      'lookaside.fbsbx.com'
    )
    for (const bad of [
      'http://lookaside.fbsbx.com/x',
      'https://evil.example.com/x',
      'https://fbsbx.com.evil.example/x',
      'https://user:pw@lookaside.fbsbx.com/x',
      'https://lookaside.fbsbx.com:8443/x',
      'https://169.254.169.254/latest',
    ]) {
      expect(() => parseMetaMediaUrl(bad)).toThrow(MediaError)
    }
  })

  it('resolves a media id with the tenant token', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ url: 'https://lookaside.fbsbx.com/m', mime_type: 'image/jpeg', file_size: '2048' })
    )
    await expect(getMediaInfo('42', creds, fetchImpl as never)).resolves.toEqual({
      url: 'https://lookaside.fbsbx.com/m',
      mimeType: 'image/jpeg',
      fileSize: 2048,
    })
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://graph.facebook.com/v25.0/42')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
    await expect(getMediaInfo('x', creds, fetchImpl as never)).rejects.toThrow('INVALID_MEDIA_ID')
  })

  it('follows redirects only to Meta hosts', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://scontent.whatsapp.net/f' } }))
      .mockResolvedValueOnce(new Response('abc', { headers: { 'content-type': 'image/png' } }))
    const media = await openMediaStream('https://lookaside.fbsbx.com/m', 'tok', { fetchImpl })
    expect(media.contentType).toBe('image/png')
    expect(new TextDecoder().decode(await readAll(media.stream))).toBe('abc')

    const evil = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'http://10.0.0.1/admin' } }))
    await expect(openMediaStream('https://lookaside.fbsbx.com/m', 'tok', { fetchImpl: evil })).rejects.toThrow(
      'MEDIA_HOST_REJECTED'
    )
    expect(evil).toHaveBeenCalledTimes(1)
  })

  it('caps the body by declared length and by streamed bytes', async () => {
    const declared = vi.fn(async () => new Response('x', { headers: { 'content-length': '999' } }))
    await expect(
      openMediaStream('https://lookaside.fbsbx.com/m', 'tok', { fetchImpl: declared, maxBytes: 10 })
    ).rejects.toThrow('MEDIA_TOO_LARGE')

    const undeclared = vi.fn(async () => new Response('0123456789abcdef'))
    const media = await openMediaStream('https://lookaside.fbsbx.com/m', 'tok', { fetchImpl: undeclared, maxBytes: 10 })
    await expect(readAll(media.stream)).rejects.toThrow('MEDIA_TOO_LARGE')
  })
})
