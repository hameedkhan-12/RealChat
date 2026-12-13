'use client'

import React, { useSyncExternalStore } from 'react'
import { greetingForHour } from '@/lib/dashboard'

/**
 * Computed in the browser so the greeting and date follow the visitor's own clock, not the
 * server's timezone (a server-rendered "Good morning" would be wrong for much of the world).
 */
const noopSubscribe = () => () => {}

export function Greeting({ name }: { name?: string | null }) {
  // Server snapshot is null so SSR renders the neutral greeting; the client
  // snapshot is the current hour, so hydration switches to the local clock.
  const hour = useSyncExternalStore(noopSubscribe, () => new Date().getHours(), () => null)
  const now = hour === null ? null : new Date()

  const greeting = now ? greetingForHour(now.getHours()) : 'Welcome back'
  const date = now
    ? now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    : ''

  return (
    <div>
      <p className="min-h-5 text-sm text-muted-foreground">{date}</p>
      <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">
        {greeting}
        {name ? `, ${name}` : ''}
      </h2>
    </div>
  )
}
