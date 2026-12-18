'use client'

import { useEffect } from 'react'

/**
 * Tells the team the buyer opened the page: once, after it has been visible
 * for a moment, so prefetches and background tabs do not count. A team member
 * previewing from the dashboard adds `?preview=1`, which is never counted.
 */
export function PlanViewBeacon({ token }: { token: string }) {
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('preview')) return
    let sent = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const send = () => {
      if (sent) return
      sent = true
      void fetch(`/api/plan/${encodeURIComponent(token)}/view`, { method: 'POST', keepalive: true }).catch(() => {})
    }
    const arm = () => {
      if (document.visibilityState === 'visible' && !timer && !sent) timer = setTimeout(send, 1500)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') arm()
      else if (timer) {
        clearTimeout(timer)
        timer = null
      }
    }
    arm()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      if (timer) clearTimeout(timer)
    }
  }, [token])
  return null
}
