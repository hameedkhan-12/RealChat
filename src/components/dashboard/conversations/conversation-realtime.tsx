'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ConversationTranscript,
  type TranscriptMessage,
} from '@/components/dashboard/conversations/conversation-transcript'
import { MessageComposer } from '@/components/dashboard/conversations/message-composer'
import { useDashboardPusher } from '@/hooks/dashboard/use-dashboard-pusher'
import {
  onGetChatMessages,
  onViewUnReadMessages,
  onGetConversationState,
  onReactToMessage,
  type ConversationState,
} from '@/actions/conversation'

type Message = TranscriptMessage

type Props = {
  conversationId: string
  domainId: string
  status: string
  assignedToUserId: string | null
  initialMessages: Message[]
  /** True only for the assigned agent (or a domain owner) of a LIVE room. */
  canCompose: boolean
  onRoomStateChange: (state: ConversationState) => void
  onActivityChange?: (lastActivityAt: Date) => void
  channel?: 'WIDGET' | 'WHATSAPP'
  timeZone?: string
}

function normalizeMessage(raw: any): Message {
  return {
    id: String(raw.id),
    senderType: raw.senderType as Message['senderType'],
    message: String(raw.message ?? ''),
    createdAt: new Date(raw.createdAt),
    seen: Boolean(raw.seen),
    senderUserId: raw.senderUserId ?? null,
    deliveryStatus: raw.deliveryStatus ?? null,
    deliveryError: raw.deliveryError ?? null,
    providerMessageId: raw.providerMessageId ?? null,
    kind: raw.kind ?? null,
    content: raw.content ?? null,
    reactions: raw.reactions ?? {},
  }
}

/** Merge by id and keep a stable chronological order. Duplicate deliveries and
 *  an event that arrives after an HTTP response cannot create duplicates. The
 *  fetched record wins, so delivery states and reactions update in place. */
function mergeMessages(previous: Message[], incoming: any[]): Message[] {
  const byId = new Map<string, Message>()
  for (const message of previous) byId.set(message.id, message)
  for (const raw of incoming) {
    const message = normalizeMessage(raw)
    byId.set(message.id, message)
  }
  return Array.from(byId.values()).sort((a, b) => {
    const delta = a.createdAt.getTime() - b.createdAt.getTime()
    return delta !== 0 ? delta : a.id.localeCompare(b.id)
  })
}

export function ConversationRealtime({
  conversationId,
  domainId,
  status,
  assignedToUserId,
  initialMessages,
  canCompose,
  onRoomStateChange,
  onActivityChange,
  channel = 'WIDGET',
  timeZone,
}: Props) {
  const [messages, setMessages] = useState<Message[]>(() => initialMessages.map(normalizeMessage))
  const [replyTo, setReplyTo] = useState<Message | null>(null)
  const isWhatsApp = channel === 'WHATSAPP'
  const [fetching, setFetching] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [statusNotice, setStatusNotice] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const inFlightRef = useRef(false)
  const pendingRef = useRef(false)
  const requestSeqRef = useRef(0)
  const seenEventIds = useRef<Set<string>>(new Set())
  const conversationRef = useRef(conversationId)
  const reconcileMessagesRef = useRef<() => void>(() => {})
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      // Invalidate any in-flight response so it cannot update an unmounted
      // component.
      requestSeqRef.current += 1
    }
  }, [])

  // If the component is reused for a different conversation (rather than
  // remounted via `key`), discard in-flight work and reset to the new initial
  // snapshot so an older response cannot overwrite the new transcript.
  useEffect(() => {
    if (conversationRef.current === conversationId) return
    conversationRef.current = conversationId
    requestSeqRef.current += 1
    inFlightRef.current = false
    pendingRef.current = false
    setMessages(initialMessages.map(normalizeMessage))
    setReplyTo(null)
    setError(null)
  }, [conversationId, initialMessages])

  // Ids on screen, so a timed re-read only marks messages read when one is new.
  const shownIdsRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    shownIdsRef.current = new Set(messages.map((m: any) => String(m.id)))
  }, [messages])

  const reconcileMessages = useCallback(async (quiet = false) => {
    // Coalesce bursts: if a fetch is already running, mark it dirty and let the
    // running fetch schedule exactly one follow-up when it finishes.
    if (inFlightRef.current) {
      pendingRef.current = true
      return
    }
    inFlightRef.current = true
    const seq = ++requestSeqRef.current
    // A timed re-read stays silent; "Receiving new message…" is for events.
    if (!quiet) setFetching(true)

    try {
      const result = await onGetChatMessages(conversationId)
      if (!mountedRef.current || seq !== requestSeqRef.current) return

      if (!result?.ok) {
        setError('Failed to load messages')
        return
      }
      const data = result.data as any
      const roomData = Array.isArray(data) ? data[0] : data
      if (!roomData) return

      const incoming: any[] = roomData.message ?? []
      const hasNew = incoming.some((m) => !shownIdsRef.current.has(String(m.id)))
      setMessages((previous) => mergeMessages(previous, incoming))
      // The agent is looking at this chat: what just arrived counts as read.
      if (hasNew && document.visibilityState === 'visible') void onViewUnReadMessages(conversationId)
      if (roomData.lastActivityAt) {
        onActivityChange?.(new Date(roomData.lastActivityAt))
      }
      setError(null)
    } catch {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setError('Failed to load messages')
      }
    } finally {
      if (mountedRef.current) setFetching(false)
      inFlightRef.current = false
      if (pendingRef.current) {
        pendingRef.current = false
        void reconcileMessagesRef.current()
      }
    }
  }, [conversationId, onActivityChange])

  useEffect(() => {
    reconcileMessagesRef.current = reconcileMessages
  }, [reconcileMessages])
  const reconcileState = useCallback(async () => {
    try {
      const result = await onGetConversationState(conversationId)
      if (!mountedRef.current) return
      if (result?.ok) {
        onRoomStateChange(result.data)
        setError(null)
      } else {
        setStatusNotice('Could not refresh conversation status. Retrying on the next event.')
      }
    } catch {
      if (mountedRef.current) {
        setStatusNotice('Could not refresh conversation status. Retrying on the next event.')
      }
    }
  }, [conversationId, onRoomStateChange])

  const reconcileAll = useCallback(() => {
    void reconcileMessages()
    void reconcileState()
  }, [reconcileMessages, reconcileState])

  const pollAll = useCallback(() => {
    void reconcileMessages(true)
    void reconcileState()
  }, [reconcileMessages, reconcileState])

  const handleMessageCreated = useCallback(
    (data: { roomId: string; messageId: string }) => {
      if (data.roomId !== conversationId) return
      if (seenEventIds.current.has(data.messageId)) return
      seenEventIds.current.add(data.messageId)
      // Pusher is only a hint: fetch the authoritative record from PostgreSQL.
      void reconcileMessages()
    },
    [conversationId, reconcileMessages],
  )

  const handleRoomUpdated = useCallback(
    (data: { roomId: string; status: string; assignedToUserId: string | null }) => {
      if (data.roomId !== conversationId) return
      setStatusNotice(`Conversation status updated to ${data.status}`)
      // Never trust the event payload as state; refetch through the authorized
      // server action.
      void reconcileState()
    },
    [conversationId, reconcileState],
  )

  const handleMessageUpdated = useCallback(
    (data: { roomId: string }) => {
      if (data.roomId === conversationId) void reconcileMessages()
    },
    [conversationId, reconcileMessages],
  )

  const react = useCallback(
    async (message: Message, emoji: string) => {
      const res = await onReactToMessage(domainId, conversationId, message.id, emoji)
      if (res?.ok) void reconcileMessages()
      else setError(res?.error ? `Reaction failed: ${res.error}` : 'Reaction failed')
    },
    [domainId, conversationId, reconcileMessages],
  )

  // Open at the latest message, and follow new ones while the agent is near the bottom.
  const scrollRef = useRef<HTMLDivElement>(null)
  const lastCount = useRef(0)
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const first = lastCount.current === 0
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160
    if (messages.length !== lastCount.current && (first || nearBottom)) el.scrollTop = el.scrollHeight
    lastCount.current = messages.length
  }, [messages.length])

  const { connected } = useDashboardPusher(domainId, conversationId, {
    onMessageCreated: handleMessageCreated,
    onMessageUpdated: handleMessageUpdated,
    onRoomUpdated: handleRoomUpdated,
    onReconnect: reconcileAll,
    onPoll: pollAll,
  })

  // `canCompose` is supplied by the parent so that only the assigned agent\n  // (or a domain owner) may reply to a LIVE conversation.
  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <div ref={scrollRef} className="flex-1 overflow-y-auto bg-muted/30 px-4 py-4 space-y-3 md:px-6">
        {!connected && (
          <div className="text-[11px] text-muted-foreground text-center">
            Reconnecting for new messages…
          </div>
        )}
        {statusNotice && (
          <div className="p-2 rounded bg-amber-50 text-amber-700 text-xs text-center border border-amber-100 mb-2">
            {statusNotice}
          </div>
        )}
        {error && (
          <div className="p-2 rounded bg-red-50 text-red-700 text-xs text-center border border-red-100 flex items-center justify-center gap-2">
            <span>{error}</span>
            <button
              type="button"
              className="underline font-medium"
              onClick={reconcileAll}
            >
              Retry
            </button>
          </div>
        )}
        {messages.length === 0 && !fetching ? (
          <div className="flex items-center justify-center text-muted-foreground text-sm p-8">
            No messages yet
          </div>
        ) : (
          <>
            <ConversationTranscript
              messages={messages}
              assignedAgentId={assignedToUserId}
              roomId={conversationId}
              timeZone={timeZone}
              onReact={isWhatsApp && canCompose ? react : undefined}
              onReply={isWhatsApp && canCompose ? setReplyTo : undefined}
            />
            {fetching && (
              <div className="text-[10px] text-muted-foreground text-center mt-2">
                Receiving new message…
              </div>
            )}
          </>
        )}
      </div>
      <div className="border-t bg-card p-3">
        {canCompose ? (
          <MessageComposer
            conversationId={conversationId}
            domainId={domainId}
            disabled={false}
            channel={channel}
            replyTo={replyTo}
            onClearReply={() => setReplyTo(null)}
            onSent={() => {
              setReplyTo(null)
              void reconcileMessages()
            }}
          />
        ) : (
          <div className="rounded-lg bg-muted/60 p-3 text-xs text-muted-foreground text-center">
            {status === 'CLOSED'
              ? 'This conversation is closed. Messages cannot be sent.'
              : status !== 'LIVE'
                ? 'Take over the conversation to reply yourself.'
                : 'You are not the assigned agent for this conversation.'}
          </div>
        )}
      </div>
    </div>
  )
}
