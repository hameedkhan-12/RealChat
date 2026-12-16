import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireDomainAccess } from '@/lib/auth'
import { handle, HttpError } from '@/lib/http'
import { listChatRooms, toInboxPageData } from '@/server/conversations/inbox'

export const dynamic = 'force-dynamic'

const Query = z.object({
  domainId: z.string().uuid(),
  status: z.enum(['BOT', 'WAITING_AGENT', 'LIVE', 'CLOSED']).optional(),
  search: z.string().trim().max(200).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})

/**
 * The inbox list for the dashboard. A plain GET (not a server action) so the
 * client can run several at once: server actions are queued one at a time,
 * which would make prefetching filters block the one the user clicked.
 */
export const GET = handle(async (req: Request) => {
  const params = Object.fromEntries(new URL(req.url).searchParams)
  const parsed = Query.safeParse(params)
  if (!parsed.success) throw new HttpError(400, 'VALIDATION')
  const { domainId, status, search, cursor, limit } = parsed.data
  await requireDomainAccess(domainId)
  const page = await listChatRooms({ domainId, status, search: search || undefined, cursor, limit })
  return NextResponse.json({ ok: true, data: toInboxPageData(page) }, { headers: { 'Cache-Control': 'private, no-store' } })
})
