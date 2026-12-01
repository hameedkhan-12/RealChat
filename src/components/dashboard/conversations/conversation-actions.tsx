'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  onTakeoverConversation,
  onCloseConversation,
  onReturnToBot,
} from '@/actions/conversation'

type Props = {
  conversationId: string
  status: string
  assignedToUserId: string | null
  currentUserId: string
  role: 'OWNER' | 'AGENT'
  /** Refetch authoritative state after a successful action. */
  onChanged: () => void | Promise<void>
}

type PendingAction = 'takeover' | 'close' | 'return' | null

function messageForError(error: string | undefined): string {
  switch (error) {
    case 'TAKEOVER_CONFLICT':
      return 'Another agent has already taken over this conversation.'
    case 'ROOM_CLOSED':
      return 'This conversation is already closed.'
    case 'NOT_CONVERSATION_OWNER':
      return 'Only the assigned agent or a domain owner can do that.'
    case 'CONVERSATION_CONFLICT':
      return 'The conversation changed while you were acting. Please try again.'
    case 'FORBIDDEN':
    case 'UNAUTHORIZED':
      return 'You do not have permission to do that.'
    default:
      return 'Action failed. Please try again.'
  }
}

export function ConversationActions({
  conversationId,
  status,
  assignedToUserId,
  currentUserId,
  role,
  onChanged,
}: Props) {
  const [pending, setPending] = useState<PendingAction>(null)
  const [error, setError] = useState<string | null>(null)

  const run = async (action: PendingAction, fn: () => Promise<any>) => {
    if (pending) return
    setPending(action)
    setError(null)
    try {
      const result = await fn()
      if (result?.ok) {
        await onChanged()
      } else {
        setError(messageForError(result?.error))
        // The race/closed outcomes change the room's authoritative state;
        // refresh so the UI hides actions that are no longer valid.
        if (
          result?.error === 'TAKEOVER_CONFLICT' ||
          result?.error === 'CONVERSATION_CONFLICT' ||
          result?.error === 'ROOM_CLOSED'
        ) {
          await onChanged()
        }
      }
    } catch {
      setError('Action failed. Please try again.')
    } finally {
      setPending(null)
    }
  }

  if (status === 'CLOSED') {
    return (
      <div className="px-4 py-2 border-b text-xs text-muted-foreground bg-muted/30">
        This conversation is closed.
      </div>
    )
  }

  const isAssignedToMe = status === 'LIVE' && assignedToUserId === currentUserId
  const canOverride = role === 'OWNER'
  const canTakeOver = status === 'WAITING_AGENT' || status === 'BOT'
  const canManageLive = status === 'LIVE' && (isAssignedToMe || canOverride)

  if (!canTakeOver && !canManageLive) {
    return (
      <div className="px-4 py-2 border-b text-xs text-muted-foreground bg-muted/30">
        {status === 'LIVE'
          ? 'This conversation is owned by another agent.'
          : 'No ownership actions are available.'}
      </div>
    )
  }

  return (
    <div className="px-4 py-2 border-b flex items-center gap-2 flex-wrap bg-muted/30">
      {canTakeOver && (
        <Button
          type="button"
          size="sm"
          disabled={pending !== null}
          onClick={() => void run('takeover', () => onTakeoverConversation(conversationId))}
        >
          {pending === 'takeover' ? 'Taking over…' : 'Take over'}
        </Button>
      )}

      {canManageLive && (
        <>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending !== null}
            onClick={() => void run('return', () => onReturnToBot(conversationId))}
          >
            {pending === 'return' ? 'Returning…' : 'Return to bot'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending !== null}
            onClick={() => void run('close', () => onCloseConversation(conversationId))}
          >
            {pending === 'close' ? 'Closing…' : 'Close conversation'}
          </Button>
        </>
      )}

      {status === 'LIVE' && !isAssignedToMe && canOverride && (
        <span className="text-[10px] text-muted-foreground">
          Owner override — another agent is assigned.
        </span>
      )}

      {error && <span className="text-xs text-destructive">{error}</span>}
    </div>
  )
}
