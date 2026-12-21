'use client'

import { useEffect, useRef, useState } from 'react'
import Pusher from 'pusher-js'
import {
  CHANNEL,
  MessageCreatedEvent,
  MessageUpdatedEvent,
  RoomUpdatedEvent,
} from '@/lib/conversation-events'

type PusherEventHandlers = {
  onMessageCreated?: (data: { roomId: string; messageId: string }) => void
  /** Reactions and similar changes to a message already shown. */
  onMessageUpdated?: (data: { roomId: string; messageId: string }) => void
  onRoomUpdated?: (data: {
    roomId: string
    status: string
    assignedToUserId: string | null
    updatedAt?: string
  }) => void
  /** Called after the connection is (re)established so callers can reconcile
   *  missed events from the database. Pusher does not replay events. */
  onReconnect?: () => void
  /** Re-read from the database on a timer. A publish can fail on the server
   *  (Pusher unreachable) even while this browser stays connected, so events
   *  alone can't be trusted to arrive. */
  onPoll?: () => void
}

/** Safety re-read while the realtime connection is up (events may still be lost)… */
export const POLL_CONNECTED_MS = 15_000
/** …and while it is down. */
export const POLL_DISCONNECTED_MS = 5_000

/** Keep a bounded set of recently seen message ids so the same message
 *  delivered on both the domain and room channel only fires once. */
function remember(set: Set<string>, id: string, limit = 500) {
  set.add(id)
  if (set.size > limit) {
    const oldest = set.values().next().value
    if (oldest !== undefined) set.delete(oldest)
  }
}

export function useDashboardPusher(
  domainId: string | undefined,
  roomId: string | undefined,
  handlers: PusherEventHandlers,
) {
  const pusherRef = useRef<Pusher | null>(null)
  const handlersRef = useRef<PusherEventHandlers>(handlers)
  const [connected, setConnected] = useState(false)

  // Keep the handlers ref in sync without re-creating the Pusher client.
  useEffect(() => {
    handlersRef.current = handlers
  }, [handlers])

  // Create/dispose the client when the domain changes. Pusher-js handles
  // automatic reconnection; we only observe it here.
  useEffect(() => {
    const key = process.env.NEXT_PUBLIC_PUSHER_KEY
    const cluster = process.env.NEXT_PUBLIC_PUSHER_CLUSTER
    if (!key || !cluster || !domainId) return

    const pusher = new Pusher(key, {
      cluster,
      authEndpoint: '/api/pusher/auth',
      disableStats: true,
      enabledTransports: ['ws', 'wss'],
    })
    pusherRef.current = pusher

    const onConnected = () => {
      setConnected(true)
      handlersRef.current.onReconnect?.()
    }
    const onDisconnected = () => setConnected(false)
    const onUnavailable = () => setConnected(false)

    pusher.connection.bind('connected', onConnected)
    pusher.connection.bind('disconnected', onDisconnected)
    pusher.connection.bind('unavailable', onUnavailable)

    return () => {
      pusher.connection.unbind('connected', onConnected)
      pusher.connection.unbind('disconnected', onDisconnected)
      pusher.connection.unbind('unavailable', onUnavailable)
      pusher.disconnect()
      pusherRef.current = null
      setConnected(false)
    }
  }, [domainId])

  // (Re)subscribe whenever the domain or open room changes. Cleanup removes
  // the old bindings/channels so a conversation switch cannot leak events
  // from the previous room.
  useEffect(() => {
    const pusher = pusherRef.current
    if (!pusher || !domainId) return

    const seenMessageIds = new Set<string>()
    const lastRoomEvent = new Map<string, string>()

    const onMessage = (data: MessageCreatedEvent) => {
      if (!data?.roomId || !data?.messageId) return
      if (seenMessageIds.has(data.messageId)) return
      remember(seenMessageIds, data.messageId)
      handlersRef.current.onMessageCreated?.({
        roomId: data.roomId,
        messageId: data.messageId,
      })
    }

    // Updates repeat for the same message (several reactions), so they are
    // not de-duplicated by id; the room + domain double delivery only causes
    // a coalesced refetch.
    const onMessageUpdated = (data: MessageUpdatedEvent) => {
      if (!data?.roomId || !data?.messageId) return
      handlersRef.current.onMessageUpdated?.({ roomId: data.roomId, messageId: data.messageId })
    }

    const onRoom = (data: RoomUpdatedEvent) => {
      if (!data?.roomId) return
      // The detail view only cares about its own room.
      if (roomId && data.roomId !== roomId) return
      // The same transition is published on both the domain and room channel.
      // Drop only exact duplicate deliveries; two genuinely different rapid
      // transitions must both reach the handler.
      const eventKey = `${data.status}|${data.assignedToUserId ?? ''}|${data.updatedAt ?? ''}`
      if (lastRoomEvent.get(data.roomId) === eventKey) return
      lastRoomEvent.set(data.roomId, eventKey)
      handlersRef.current.onRoomUpdated?.({
        roomId: data.roomId,
        status: data.status,
        assignedToUserId: data.assignedToUserId ?? null,
        updatedAt: data.updatedAt,
      })
    }

    const channels: string[] = [CHANNEL.domain(domainId)]
    if (roomId) channels.push(CHANNEL.room(roomId))

    const subscriptions = channels.map((name) => {
      const channel = pusher.subscribe(name)
      channel.bind('message.created', onMessage)
      channel.bind('message.updated', onMessageUpdated)
      channel.bind('room.updated', onRoom)
      return { name, channel }
    })

    return () => {
      for (const { name, channel } of subscriptions) {
        channel.unbind('message.created', onMessage)
        channel.unbind('message.updated', onMessageUpdated)
        channel.unbind('room.updated', onRoom)
        try {
          pusher.unsubscribe(name)
        } catch {
          // already unsubscribed/disconnected
        }
      }
    }
  }, [domainId, roomId])

  // Poll only while the tab is visible; a hidden tab catches up when shown.
  useEffect(() => {
    if (!domainId) return
    const tick = () => {
      if (document.visibilityState === 'visible') handlersRef.current.onPoll?.()
    }
    const timer = window.setInterval(tick, connected ? POLL_CONNECTED_MS : POLL_DISCONNECTED_MS)
    const onVisible = () => {
      if (document.visibilityState === 'visible') handlersRef.current.onPoll?.()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [domainId, connected])

  return { connected }
}
