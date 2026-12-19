import { client } from '@/lib/prisma'
import { onGetChatMessages, onGetCustomerAnswers } from '@/actions/conversation'
import { requireResourceAccess } from '@/lib/auth'
import { ConversationDetail } from '@/components/dashboard/conversations/conversation-detail'
import { ConversationSplit } from '@/components/dashboard/conversations/conversation-split'
import { LeadPanel } from '@/components/dashboard/conversations/lead-panel'
import { loadConversationLeadPanel } from '@/server/conversations/lead-panel'
import { notFound } from 'next/navigation'
import React from 'react'

type PageProps = {
  params: Promise<{ conversationId: string }>
}

export default async function ConversationDetailPage({
  params,
}: PageProps) {
  const { conversationId } = await params

  // Authorize access to this conversation (tenant-scoped). The membership
  // drives which ownership actions are offered; the server still enforces them.
  const access = await requireResourceAccess('chatRoom', conversationId)

  // Load the room to get customerId and metadata
  const room = await client.chatRoom.findUnique({
    where: { id: conversationId },
    select: {
      id: true,
      status: true,
      domainId: true,
      assignedToUserId: true,
      customerId: true,
      lastActivityAt: true,
      createdAt: true,
      flowCompletedAt: true,
      channel: true,
      domain: { select: { timezone: true } },
      project: { select: { id: true, name: true, type: true, status: true } },
      qualification: {
        select: {
          id: true,
          propertyType: true,
          budget: true,
          purpose: true,
          timeline: true,
          contactPreference: true,
          status: true,
          notes: true,
          updatedAt: true,
        },
      },
    },
  })

  if (!room) {
    notFound()
  }

  // Messages, customer answers, the agent's name and the lead panel, all at
  // once. Opening the conversation also marks the buyer's messages as read.
  const [messagesRes, answersRes, assignedAgent, panel] = await Promise.all([
    onGetChatMessages(conversationId),
    onGetCustomerAnswers(room.customerId),
    room.assignedToUserId
      ? client.user.findUnique({ where: { id: room.assignedToUserId }, select: { id: true, fullname: true } })
      : null,
    loadConversationLeadPanel(conversationId, room.domainId),
    client.chatMessage.updateMany({ where: { chatRoomId: conversationId, senderType: 'VISITOR', seen: false }, data: { seen: true } }),
  ])

  const messagesData = messagesRes?.ok ? (messagesRes.data as any[]) : []
  const roomData = messagesData[0]
  const messages = roomData?.message ?? []
  const customer = roomData?.customer ?? { email: null, name: null, phone: null }

  const answersData = answersRes?.ok ? (answersRes.data as any) : null
  const questions = answersData?.questions ?? []
  const flowCompletedAt = room.flowCompletedAt

  return (
    <ConversationSplit
      chat={
        <ConversationDetail
          conversation={{
            id: conversationId,
            status: room.status,
            assignedToUserId: room.assignedToUserId,
            lastActivityAt: room.lastActivityAt,
            createdAt: room.createdAt,
            customer,
            flowCompletedAt,
            assignedAgent,
            channel: room.channel,
          }}
          domainId={room.domainId}
          initialMessages={messages}
          currentUserId={access.user.id}
          role={access.membership.role}
          timeZone={room.domain.timezone}
        />
      }
      panel={
        panel && (
          <LeadPanel
            key={conversationId}
            roomId={room.id}
            role={access.membership.role}
            panel={panel}
            project={room.project}
            qualification={room.qualification}
            questions={questions}
            flowCompletedAt={flowCompletedAt}
            timeZone={room.domain.timezone}
          />
        )
      }
    />
  )
}
