import { NextResponse } from 'next/server'
import { handle, assertSameOrigin, HttpError, readJson } from '@/lib/http'
import { rateLimit, getClientIp } from '@/lib/rate-limit'
import { requireWidgetSession } from '@/lib/widget-auth'
import { CallbackBody } from '@/lib/validation'
import { client } from '@/lib/prisma'
import { ensureLeadForRoom } from '@/server/leads'
import { publishMessageCreated } from '@/server/conversation-ownership'

/**
 * A visitor asks to be called back, usually after asking for a person out of
 * hours. Saves the number on the contact, makes sure a lead exists so the
 * sales team (and any connected CRM) sees it, and notes it in the transcript.
 */
export const POST = handle(async (req: Request): Promise<NextResponse> => {
  assertSameOrigin(req)
  const rl = await rateLimit(`callback:${getClientIp(req)}`, 5, 60, true)
  if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')

  const { room } = await requireWidgetSession(req)
  if (!room.consentAt) throw new HttpError(403, 'CONSENT_REQUIRED')
  if (room.status === 'CLOSED') throw new HttpError(409, 'ROOM_CLOSED')
  const input = await readJson(req, CallbackBody, 2_048)

  const note = `Callback requested on ${input.phone}.`
  const message = await client.$transaction(async (tx) => {
    await tx.customer.update({
      where: { id: room.customerId },
      data: {
        phone: input.phone,
        // Never overwrite a name the visitor already gave.
        ...(input.name && !room.customer?.name?.trim() ? { name: input.name } : {}),
      },
    })
    const lead = await ensureLeadForRoom(tx, room.id)
    if (lead) {
      await tx.leadActivity.create({
        data: {
          leadId: lead.id,
          domainId: room.domainId,
          type: 'NOTE_ADDED',
          metadata: { callbackRequested: true, phone: input.phone, note },
        },
      })
    }
    return tx.chatMessage.create({
      data: {
        chatRoomId: room.id,
        message: "Thanks! We'll call you back as soon as we're in.",
        senderType: 'BOT',
        kind: 'CALLBACK_CONFIRMED',
        metadata: { callback: { phone: input.phone } },
      },
      select: { id: true, message: true, createdAt: true },
    })
  })
  await publishMessageCreated(room.id, message.id, room.domainId)

  return NextResponse.json({
    ok: true,
    messages: [{ id: message.id, senderType: 'BOT', content: message.message, createdAt: message.createdAt }],
  })
})
