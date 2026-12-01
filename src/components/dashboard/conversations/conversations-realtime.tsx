'use client'

import { useCallback, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { useDashboardPusher } from '@/hooks/dashboard/use-dashboard-pusher'

/**
 * Keeps the server-rendered inbox fresh without polling.
 *
 * `message.created` and `room.updated` are only notifications. On either one
 * (and after a reconnect) we re-render the server component, which re-reads the
 * authoritative, tenant-scoped conversation list. Multiple events in a burst
 * are coalesced into a single refresh.
 */
export function ConversationsRealtime({ domainId }: { domainId?: string }) {
  const router = useRouter()
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const scheduleRefresh = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      router.refresh()
    }, 150)
  }, [router])

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const { connected } = useDashboardPusher(domainId, undefined, {
    onMessageCreated: scheduleRefresh,
    onRoomUpdated: scheduleRefresh,
    onReconnect: scheduleRefresh,
  })

  if (!domainId) return null

  return (
    <span
      className={`inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-full border ${
        connected
          ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
          : 'text-amber-700 bg-amber-50 border-amber-200'
      }`}
      title={connected ? 'Realtime connected' : 'Realtime disconnected'}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full ${
          connected ? 'bg-emerald-500' : 'bg-amber-500'
        }`}
      />
      {connected ? 'Live' : 'Reconnecting…'}
    </span>
  )
}
