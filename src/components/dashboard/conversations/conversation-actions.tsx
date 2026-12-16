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
  /** Refetch authoritative state after an action (runs in the background). */
  onChanged: () => void | Promise<void>
  /**
   * Apply the expected outcome before the server answers, so the buttons and
   * composer switch instantly. A failed action calls `onChanged`, which puts
   * the authoritative state back.
   */
  onOptimistic?: (patch: { status: string; assignedToUserId: string | null }) => void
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
  onOptimistic,
}: Props) {
  const [pending, setPending] = useState<PendingAction>(null)
  const [error, setError] = useState<string | null>(null)

  const expected = (action: Exclude<PendingAction, null>) =>
    action === 'takeover'
      ? { status: 'LIVE', assignedToUserId: currentUserId }
      : action === 'return'
        ? { status: 'BOT', assignedToUserId: null }
        : { status: 'CLOSED', assignedToUserId: null }

  const run = async (action: Exclude<PendingAction, null>, fn: () => Promise<any>) => {
    if (pending) return
    setPending(action)
    setError(null)
    onOptimistic?.(expected(action))
    try {
      const result = await fn()
      if (!result?.ok) setError(messageForError(result?.error))
    } catch {
      setError('Action failed. Please try again.')
    } finally {
      setPending(null)
      // Reconcile with the server either way: confirms a success (agent name,
      // timestamps) and undoes the optimistic patch after a failure or a lost
      // race. Not awaited, so the buttons are free again at once.
      void onChanged()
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
