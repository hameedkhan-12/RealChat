import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InboxList } from '@/components/dashboard/conversations/inbox-list'
import type { InboxPageData, InboxRow } from '@/lib/inbox'

const handlersRef: { current: any } = { current: null }
vi.mock('@/hooks/dashboard/use-dashboard-pusher', () => ({
  useDashboardPusher: (_domainId: string, _roomId: string, handlers: any) => {
    handlersRef.current = handlers
    return { connected: true }
  },
}))

const DOMAIN = '11111111-1111-4111-8111-111111111111'

function row(id: string, name: string, status: string, minutesAgo = 1): InboxRow {
  const at = new Date(Date.now() - minutesAgo * 60_000).toISOString()
  return {
    id,
    status,
    createdAt: at,
    lastActivityAt: at,
    customer: { id: `c-${id}`, name, email: null, phone: null },
    assignedToUserId: null,
    latestMessage: `hello from ${name}`,
    project: null,
    qualificationStatus: null,
  }
}

const ALL: InboxPageData = {
  items: [row('r1', 'Ayesha', 'WAITING_AGENT', 1), row('r2', 'Bilal', 'LIVE', 2), row('r3', 'Danish', 'CLOSED', 3)],
  nextCursor: null,
}

/** A fetch whose answers we release by hand, keyed by the status asked for. */
function controlledFetch() {
  const waiting = new Map<string, Array<(data: InboxPageData) => void>>()
  const calls: URL[] = []
  const fn = vi.fn((input: string) => {
    const url = new URL(input, 'http://localhost')
    calls.push(url)
    const key = url.searchParams.get('status') ?? 'ALL'
    return new Promise<Response>((resolve) => {
      const list = waiting.get(key) ?? []
      list.push((data) => resolve(new Response(JSON.stringify({ ok: true, data }), { status: 200 })))
      waiting.set(key, list)
    })
  })
  const release = async (key: string, data: InboxPageData) => {
    const list = waiting.get(key) ?? []
    waiting.set(key, [])
    await act(async () => {
      for (const r of list) r(data)
    })
  }
  return { fn, calls, release }
}

describe('InboxList', () => {
  let f: ReturnType<typeof controlledFetch>

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    f = controlledFetch()
    vi.stubGlobal('fetch', f.fn)
    window.history.replaceState(null, '', '/conversations')
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('switches filter at once from rows it already has, then shows the server answer', async () => {
    render(<InboxList domainId={DOMAIN} initial={ALL} initialSearch="" />)
    expect(screen.getByText('Ayesha')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Live' }))
    // No wait: the live row is on screen before any response.
    expect(screen.getByText('Bilal')).toBeTruthy()
    expect(screen.queryByText('Ayesha')).toBeNull()
    expect(window.location.search).toBe('?status=LIVE')

    await f.release('LIVE', { items: [row('r2', 'Bilal', 'LIVE'), row('r9', 'Erum', 'LIVE', 9)], nextCursor: null })
    expect(screen.getByText('Erum')).toBeTruthy()
  })

  it('prefetches the other filters so later switches need no request', async () => {
    render(<InboxList domainId={DOMAIN} initial={ALL} initialSearch="" />)
    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    const statuses = f.calls.map((u) => u.searchParams.get('status')).sort()
    expect(statuses).toEqual(['BOT', 'CLOSED', 'LIVE', 'WAITING_AGENT'])
    await f.release('CLOSED', { items: [row('r3', 'Danish', 'CLOSED')], nextCursor: null })

    const before = f.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Closed' }))
    expect(screen.getByText('Danish')).toBeTruthy()
    expect(f.calls.length).toBe(before)
  })

  it('moves a row when its status changes in realtime, without a page refresh', async () => {
    render(<InboxList domainId={DOMAIN} initial={ALL} initialStatus="WAITING_AGENT" initialSearch="" />)
    expect(screen.getByText('Ayesha')).toBeTruthy()

    act(() => {
      handlersRef.current.onRoomUpdated({ roomId: 'r1', status: 'LIVE', assignedToUserId: 'u1' })
    })
    expect(screen.queryByText('Ayesha')).toBeNull()

    await act(async () => {
      vi.advanceTimersByTime(400)
    })
    expect(f.calls.some((u) => u.searchParams.get('status') === 'WAITING_AGENT')).toBe(true)
  })

  it('ignores the first connect but reloads after a reconnect', async () => {
    render(<InboxList domainId={DOMAIN} initial={ALL} initialStatus="LIVE" initialSearch="x" />)
    act(() => handlersRef.current.onReconnect())
    await act(async () => {
      vi.advanceTimersByTime(400)
    })
    expect(f.calls).toHaveLength(0)

    act(() => handlersRef.current.onReconnect())
    await act(async () => {
      vi.advanceTimersByTime(400)
    })
    expect(f.calls).toHaveLength(1)
  })

  it('searches after typing pauses and sends the term to the server', async () => {
    render(<InboxList domainId={DOMAIN} initial={ALL} initialStatus="CLOSED" initialSearch="q" />)
    fireEvent.change(screen.getByRole('textbox', { name: /search conversations/i }), { target: { value: 'dan' } })
    expect(f.calls).toHaveLength(0)
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    await waitFor(() => expect(f.calls.at(-1)?.searchParams.get('search')).toBe('dan'))
    expect(window.location.search).toContain('search=dan')
  })

  it('shows unread counts, channel and stage, and treats the open conversation as read', () => {
    const items: InboxRow[] = [
      { ...row('r1', 'Ayesha', 'LIVE', 1), channel: 'WHATSAPP', unread: 3, leadStatus: 'NEGOTIATION', assigneeName: 'Asma Tariq' },
      { ...row('r2', 'Bilal', 'BOT', 2), channel: 'WIDGET', unread: 2 },
    ]
    const { rerender } = render(<InboxList domainId={DOMAIN} initial={{ items, nextCursor: null }} initialSearch="" />)
    expect(screen.getByText('3')).toBeTruthy()
    expect(screen.getByText('2')).toBeTruthy()
    expect(screen.getByText('Negotiation')).toBeTruthy()
    expect(screen.getByText('Asma')).toBeTruthy()
    expect(screen.getAllByText('WhatsApp').length).toBe(1)

    // Opening Bilal's chat clears its badge, and it stays clear after moving on.
    rerender(<InboxList domainId={DOMAIN} initial={{ items, nextCursor: null }} initialSearch="" activeId="r2" />)
    expect(screen.queryByText('2')).toBeNull()
    expect(screen.getByRole('link', { current: 'page' }).getAttribute('href')).toBe('/conversations/r2')
    rerender(<InboxList domainId={DOMAIN} initial={{ items, nextCursor: null }} initialSearch="" activeId="r1" />)
    expect(screen.queryByText('2')).toBeNull()
    expect(screen.queryByText('3')).toBeNull()
  })

  it('moves to the next conversation with j and arrow keys, but not while typing', () => {
    const clicks: string[] = []
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement).closest('a')
      if (a) {
        e.preventDefault()
        clicks.push(a.getAttribute('href')!)
      }
    }
    document.addEventListener('click', onClick, true)
    try {
      render(<InboxList domainId={DOMAIN} initial={ALL} initialSearch="" activeId="r1" />)
      fireEvent.keyDown(window, { key: 'j' })
      expect(clicks).toEqual(['/conversations/r2'])
      expect(document.activeElement?.getAttribute('href')).toBe('/conversations/r2')

      fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
      expect(clicks).toEqual(['/conversations/r2', '/conversations/r3'])

      fireEvent.keyDown(screen.getByLabelText('Search conversations'), { key: 'j' })
      expect(clicks).toHaveLength(2)
    } finally {
      document.removeEventListener('click', onClick, true)
    }
  })
})
