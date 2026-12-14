import 'server-only'
import { client } from '@/lib/prisma'
import { logger } from '@/lib/logger'
import { publishMessageCreated } from '@/server/conversation-ownership'
import { sendAgentWhatsAppReply } from '@/server/communications/whatsapp/whatsapp.service'
import { escalateToHuman } from '@/server/handoff'
import { runSalesAgent } from '@/server/agent/run'
import type { AgentProvider } from '@/server/agent/provider'

export type WhatsAppAgentOutcome = 'replied' | 'handed_off' | 'skipped' | 'discarded'

/**
 * Answers the latest inbound WhatsApp message of a room the bot owns. When the
 * agent cannot answer (off, over its monthly limit, a model failure) the chat
 * goes to the sales team, so a WhatsApp customer is never left unanswered.
 */
export async function replyOnWhatsApp(roomId: string, provider?: AgentProvider | null): Promise<WhatsAppAgentOutcome> {
  const room = await client.chatRoom.findFirst({
    where: { id: roomId, channel: 'WHATSAPP', status: 'BOT' },
    select: { id: true, domainId: true, customer: { select: { email: true, phone: true } } },
  })
  if (!room) return 'skipped'

  // Answer only an unanswered customer message: a retried job or a second
  // webhook for the same burst must not reply twice.
  const last = await client.chatMessage.findFirst({
    where: { chatRoomId: roomId },
    orderBy: { createdAt: 'desc' },
    select: { senderType: true },
  })
  if (last?.senderType !== 'VISITOR') return 'skipped'

  const agent = await runSalesAgent({ domainId: room.domainId, roomId, channel: 'WHATSAPP', provider })

  if (agent.status !== 'replied') {
    if (!(agent.status === 'failed' && agent.handedOff)) {
      const hasCustomer = Boolean(room.customer.email || room.customer.phone)
      await escalateToHuman({ id: room.id, domainId: room.domainId, hasCustomer })
    }
    return 'handed_off'
  }

  // Claim the room as in the website chat: a person who took over while the
  // agent was thinking wins, and the agent's reply is dropped.
  const owned = agent.handedOff ? 'WAITING_AGENT' : 'BOT'
  const message = await client.$transaction(async (tx) => {
    const claim = await tx.chatRoom.updateMany({
      where: { id: room.id, status: owned },
      data: { lastActivityAt: new Date() },
    })
    if (claim.count === 0) return null
    return tx.chatMessage.create({
      data: {
        chatRoomId: room.id,
        message: agent.reply,
        senderType: 'BOT',
        kind: 'AI_AGENT',
        deliveryStatus: 'QUEUED',
        metadata: {
          channel: 'WHATSAPP',
          effects: agent.effects,
          model: agent.model,
          toolCalls: agent.toolCalls,
          content: { kind: 'text', text: agent.reply },
        },
      },
      select: { id: true },
    })
  })
  if (!message) return 'discarded'

  await publishMessageCreated(room.id, message.id, room.domainId)
  try {
    await sendAgentWhatsAppReply({ domainId: room.domainId, roomId: room.id, messageId: message.id, content: agent.reply })
  } catch (error) {
    const code = error instanceof Error ? error.message : String(error)
    await client.chatMessage.updateMany({
      where: { id: message.id },
      data: { deliveryStatus: 'FAILED', deliveryError: code.slice(0, 200) },
    })
    logger.warn('ai agent whatsapp send failed', { roomId: room.id, error: code })
  }
  return agent.handedOff ? 'handed_off' : 'replied'
}

/** Runs the agent for each room, one at a time; never throws. */
export async function replyOnWhatsAppRooms(roomIds: readonly string[]): Promise<void> {
  for (const roomId of new Set(roomIds)) {
    try {
      await replyOnWhatsApp(roomId)
    } catch (error) {
      logger.error('ai agent whatsapp reply failed', {
        roomId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}
