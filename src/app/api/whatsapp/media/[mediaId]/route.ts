import { z } from 'zod'
import { client } from '@/lib/prisma'
import { handle, HttpError } from '@/lib/http'
import { requireResourceAccess } from '@/lib/auth'
import { rateLimit } from '@/lib/rate-limit'
import { logger } from '@/lib/logger'
import { getRoomWhatsAppCredentials } from '@/server/communications/whatsapp/whatsapp.service'
import {
  getMediaInfo,
  isMetaMediaId,
  MediaError,
  openMediaStream,
} from '@/server/communications/whatsapp/media'

export const dynamic = 'force-dynamic'

const Query = z.object({ roomId: z.string().uuid() })

/**
 * Streams an inbound WhatsApp attachment to an agent. The media id must
 * belong to a message in a room the agent can access, so a member of one
 * workspace can never pull another tenant's media with a guessed id.
 */
export const GET = handle(
  async (req: Request, ctx: { params: Promise<{ mediaId: string }> }): Promise<Response> => {
    const { mediaId } = await ctx.params
    if (!isMetaMediaId(mediaId)) throw new HttpError(400, 'INVALID_MEDIA_ID')
    const query = Query.safeParse(Object.fromEntries(new URL(req.url).searchParams))
    if (!query.success) throw new HttpError(400, 'ROOM_ID_REQUIRED')

    const { user, domainId } = await requireResourceAccess('chatRoom', query.data.roomId, 'AGENT')
    const rl = await rateLimit(`wa-media:${user.id}`, 120, 60)
    if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')

    const owned = await client.chatMessage.findFirst({
      where: {
        chatRoomId: query.data.roomId,
        metadata: { path: ['content', 'media', 'id'], equals: mediaId },
      },
      select: { id: true },
    })
    if (!owned) throw new HttpError(404, 'MEDIA_NOT_FOUND')

    const credentials = await getRoomWhatsAppCredentials(query.data.roomId, domainId)
    if (!credentials) throw new HttpError(409, 'WHATSAPP_NOT_CONFIGURED')

    try {
      const info = await getMediaInfo(mediaId, credentials)
      const media = await openMediaStream(info.url, credentials.accessToken)
      const headers = new Headers({
        'Content-Type': media.contentType || info.mimeType,
        // Never let the browser sniff or render attacker-chosen HTML/SVG inline.
        'Content-Disposition': 'attachment',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': 'private, max-age=3600',
      })
      if (/^(image|video|audio)\//.test(media.contentType) && !/svg/i.test(media.contentType)) {
        headers.set('Content-Disposition', 'inline')
      }
      if (media.contentLength !== null) headers.set('Content-Length', String(media.contentLength))
      return new Response(media.stream, { status: 200, headers })
    } catch (error) {
      if (error instanceof MediaError) {
        logger.warn('whatsapp media proxy failed', { code: error.code })
        throw new HttpError(error.code === 'MEDIA_TOO_LARGE' ? 413 : 502, error.code)
      }
      throw error
    }
  }
)
