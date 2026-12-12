import { client } from '@/lib/prisma'
import { onGetChatMessages, onGetCustomerAnswers } from '@/actions/conversation'
import { requireResourceAccess } from '@/lib/auth'
import InfoBar from '@/components/infobar'
import { CustomerPanel } from '@/components/dashboard/conversations/customer-panel'
import { ConversationDetail } from '@/components/dashboard/conversations/conversation-detail'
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

  // Fetch messages and customer answers in parallel (both tenant-scoped)
  const [messagesRes, answersRes] = await Promise.all([
    onGetChatMessages(conversationId),
    onGetCustomerAnswers(room.customerId),
  ])

  // Resolve assigned agent name
  let assignedAgent = null
  if (room.assignedToUserId) {
    const user = await client.user.findUnique({
      where: { id: room.assignedToUserId },
      select: { id: true, fullname: true },
    })
    if (user) assignedAgent = { id: user.id, fullname: user.fullname }
  }

  const messagesData = messagesRes?.ok ? (messagesRes.data as any[]) : []
  const roomData = messagesData[0]
  const messages = roomData?.message ?? []
  const customer = roomData?.customer ?? { email: null, name: null, phone: null }

  const answersData = answersRes?.ok ? (answersRes.data as any) : null
  const questions = answersData?.questions ?? []
  const flowCompletedAt = room.flowCompletedAt

  return (
    <div className="w-full h-full flex flex-col">
      <InfoBar />
      <div className="flex-1 flex overflow-hidden">
        {/* Left: header + ownership actions + realtime transcript + composer */}
        <div className="flex-1 flex flex-col overflow-hidden border-r border-border">
          <ConversationDetail
            conversation={{
              id: conversationId,
              status: room.status,
              assignedToUserId: room.assignedToUserId,
              lastActivityAt: room.lastActivityAt,
              createdAt: room.createdAt,
              customer,
              flowCompletedAt: room.flowCompletedAt,
              assignedAgent,
              channel: room.channel,
            }}
            domainId={room.domainId}
            initialMessages={messages}
            currentUserId={access.user.id}
            role={access.membership.role}
          />
        </div>

        {/* Right: customer panel */}
        <div className="w-[340px] border-l border-border flex flex-col overflow-hidden">
          <CustomerPanel
            customer={{
              id: room.customerId,
              email: customer.email,
              name: customer.name,
              phone: customer.phone,
              consentAt: answersData?.consentAt ?? null,
              chatRooms: answersData?.chatRooms ?? [],
            }}
            questions={questions}
            flowCompletedAt={room.flowCompletedAt}
            roomId={room.id}
            project={room.project}
            qualification={room.qualification}
            canEditQualification={true}
          />
        </div>
      </div>
    </div>
  )
}
