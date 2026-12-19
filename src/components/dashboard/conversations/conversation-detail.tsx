'use client'

import { useCallback, useState } from 'react'
import { ConversationHeader } from '@/components/dashboard/conversations/conversation-header'
import { ConversationActions } from '@/components/dashboard/conversations/conversation-actions'
import { ConversationRealtime } from '@/components/dashboard/conversations/conversation-realtime'
import {
  onGetConversationState,
  type ConversationState,
} from '@/actions/conversation'

type Message = {
  id: string
  senderType: 'VISITOR' | 'BOT' | 'AGENT'
  message: string
  createdAt: Date
  seen: boolean
  senderUserId: string | null
}

type Conversation = {
  id: string
  status: string
  assignedToUserId: string | null
  lastActivityAt: Date | null
  createdAt: Date | null
  customer: {
    id: string
    name: string | null
    email: string | null
    phone: string | null
  }
  flowCompletedAt: Date | null
  assignedAgent?: { id: string; fullname: string | null } | null
  channel?: 'WIDGET' | 'WHATSAPP'
}

type Props = {
  conversation: Conversation
  domainId: string
  initialMessages: Message[]
  currentUserId: string
  role: 'OWNER' | 'AGENT'
  /** The website's timezone, for message times. */
  timeZone?: string
}

/**
 * Client-owned conversation state. The server page supplies the initial
 * snapshot; realtime events trigger an authorized refetch of the authoritative
 * room state instead of trusting the event payload.
 */
export function ConversationDetail({
  conversation,
  domainId,
  initialMessages,
  currentUserId,
  role,
  timeZone,
}: Props) {
  const [status, setStatus] = useState(conversation.status)
  const [assignedToUserId, setAssignedToUserId] = useState(conversation.assignedToUserId)
  const [assignedAgent, setAssignedAgent] = useState(conversation.assignedAgent ?? null)
  const [lastActivityAt, setLastActivityAt] = useState(conversation.lastActivityAt)

  const applyState = useCallback((state: ConversationState) => {
    setStatus(state.status)
    setAssignedToUserId(state.assignedToUserId)
    setAssignedAgent(state.assignedAgent)
    setLastActivityAt(state.lastActivityAt)
  }, [])

  const refreshState = useCallback(async () => {
    const result = await onGetConversationState(conversation.id)
    if (result?.ok) applyState(result.data)
  }, [conversation.id, applyState])

  const applyOptimistic = useCallback((patch: { status: string; assignedToUserId: string | null }) => {
    setStatus(patch.status)
    setAssignedToUserId(patch.assignedToUserId)
    if (patch.assignedToUserId === null) setAssignedAgent(null)
  }, [])

  const handleActivity = useCallback((at: Date) => {
    setLastActivityAt(at)
  }, [])

  const canCompose =
    status === 'LIVE' &&
    (assignedToUserId === currentUserId || role === 'OWNER')
  return (
    <>
      <ConversationHeader
        conversation={{
          ...conversation,
          status,
          assignedToUserId,
          assignedAgent,
          lastActivityAt,
        }}
        actions={
          <ConversationActions
            conversationId={conversation.id}
            status={status}
            assignedToUserId={assignedToUserId}
            currentUserId={currentUserId}
            role={role}
            onChanged={refreshState}
            onOptimistic={applyOptimistic}
          />
        }
      />
      <ConversationRealtime
        key={conversation.id}
        conversationId={conversation.id}
        domainId={domainId}
        status={status}
        assignedToUserId={assignedToUserId}
        initialMessages={initialMessages}
        canCompose={canCompose}
        onRoomStateChange={applyState}
        onActivityChange={handleActivity}
        channel={conversation.channel}
        timeZone={timeZone}
      />
    </>
  )
}
