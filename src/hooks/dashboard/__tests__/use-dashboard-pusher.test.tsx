import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POLL_CONNECTED_MS, POLL_DISCONNECTED_MS, useDashboardPusher } from '@/hooks/dashboard/use-dashboard-pusher'

const { pusherInstances } = vi.hoisted(() => ({ pusherInstances: [] as any[] }))

vi.mock('pusher-js', () => {
  class MockChannel {
    handlers = new Map<string, Set<(...args: any[]) => void>>()
    constructor(public name: string) {}
    bind(event: string, handler: (...args: any[]) => void) {
      if (!this.handlers.has(event)) this.handlers.set(event, new Set())
      this.handlers.get(event)!.add(handler)
    }
    unbind(event: string, handler: (...args: any[]) => void) {
      this.handlers.get(event)?.delete(handler)
    }
    emit(event: string, data: any) {
      for (const handler of this.handlers.get(event) ?? []) handler(data)
    }
  }

  class MockPusher {
    options: any
    channels = new Map<string, MockChannel>()
    connectionHandlers = new Map<string, Set<(...args: any[]) => void>>()
    connection = {
      bind: (event: string, handler: (...args: any[]) => void) => {
        if (!this.connectionHandlers.has(event)) this.connectionHandlers.set(event, new Set())
        this.connectionHandlers.get(event)!.add(handler)
      },
      unbind: (event: string, handler: (...args: any[]) => void) => {
        this.connectionHandlers.get(event)?.delete(handler)
      },
    }
    constructor(_key: string, options: any) {
      this.options = options
      pusherInstances.push(this)
    }
    subscribe(name: string) {
      if (!this.channels.has(name)) this.channels.set(name, new MockChannel(name))
      return this.channels.get(name)!
    }
    unsubscribe(name: string) {
      this.channels.delete(name)
    }
    disconnect = vi.fn()
    emitConnection(event: string) {
      for (const handler of this.connectionHandlers.get(event) ?? []) handler()
    }
    emit(channelName: string, event: string, data: any) {
      this.channels.get(channelName)?.emit(event, data)
    }
  }

  return { default: MockPusher }
})

describe('useDashboardPusher', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_PUSHER_KEY', 'key')
    vi.stubEnv('NEXT_PUBLIC_PUSHER_CLUSTER', 'eu')
    pusherInstances.length = 0
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllEnvs()
  })

  it('subscribes to the domain channel and the open room channel', () => {
    renderHook(() =>
      useDashboardPusher('domain-1', 'room-1', {}),
    )
    const pusher = pusherInstances[0]
    expect(pusher).toBeDefined()
    expect(Array.from(pusher.channels.keys()).sort()).toEqual([
      'private-domain-domain-1',
      'private-room-room-1',
    ])
  })

  it('deduplicates the same message delivered on the domain and room channels', () => {
    const onMessageCreated = vi.fn()
    renderHook(() =>
      useDashboardPusher('domain-1', 'room-1', { onMessageCreated }),
    )
    const pusher = pusherInstances[0]
    const payload = { roomId: 'room-1', messageId: 'msg-1' }

    act(() => {
      pusher.emit('private-domain-domain-1', 'message.created', payload)
      pusher.emit('private-room-room-1', 'message.created', payload)
    })

    expect(onMessageCreated).toHaveBeenCalledTimes(1)
    expect(onMessageCreated).toHaveBeenCalledWith({ roomId: 'room-1', messageId: 'msg-1' })
  })

  it('deduplicates the same room update on both channels but keeps rapid distinct updates', () => {
    const onRoomUpdated = vi.fn()
    renderHook(() =>
      useDashboardPusher('domain-1', 'room-1', { onRoomUpdated }),
    )
    const pusher = pusherInstances[0]

    act(() => {
      const first = {
        roomId: 'room-1',
        status: 'WAITING_AGENT',
        assignedToUserId: null,
        updatedAt: '2026-01-01T00:00:00.000Z',
      }
      pusher.emit('private-domain-domain-1', 'room.updated', first)
      pusher.emit('private-room-room-1', 'room.updated', first)

      pusher.emit('private-domain-domain-1', 'room.updated', {
        roomId: 'room-1',
        status: 'LIVE',
        assignedToUserId: 'agent-1',
        updatedAt: '2026-01-01T00:00:00.001Z',
      })
    })

    expect(onRoomUpdated).toHaveBeenCalledTimes(2)
  })

  it('ignores room updates for a different open room', () => {
    const onRoomUpdated = vi.fn()
    renderHook(() =>
      useDashboardPusher('domain-1', 'room-1', { onRoomUpdated }),
    )
    const pusher = pusherInstances[0]

    act(() => {
      pusher.emit('private-domain-domain-1', 'room.updated', {
        roomId: 'room-2',
        status: 'LIVE',
        assignedToUserId: 'agent-1',
      })
    })

    expect(onRoomUpdated).not.toHaveBeenCalled()
  })

  it('tracks connection state and calls onReconnect when the connection is restored', () => {
    const onReconnect = vi.fn()
    const { result } = renderHook(() =>
      useDashboardPusher('domain-1', 'room-1', { onReconnect }),
    )
    const pusher = pusherInstances[0]

    act(() => pusher.emitConnection('connected'))
    expect(result.current.connected).toBe(true)
    expect(onReconnect).toHaveBeenCalledTimes(1)

    act(() => pusher.emitConnection('disconnected'))
    expect(result.current.connected).toBe(false)

    act(() => pusher.emitConnection('connected'))
    expect(onReconnect).toHaveBeenCalledTimes(2)
  })

  it('unsubscribes the previous room and subscribes the new one when the conversation changes', () => {
    const { rerender } = renderHook(
      ({ roomId }: { roomId: string }) =>
        useDashboardPusher('domain-1', roomId, {}),
      { initialProps: { roomId: 'room-1' } },
    )
    const pusher = pusherInstances[0]
    expect(pusher.channels.has('private-room-room-1')).toBe(true)

    rerender({ roomId: 'room-2' })

    expect(pusher.channels.has('private-room-room-1')).toBe(false)
    expect(pusher.channels.has('private-room-room-2')).toBe(true)
    expect(pusher.channels.has('private-domain-domain-1')).toBe(true)
  })

  it('disconnects and clears subscriptions on unmount', () => {
    const { unmount } = renderHook(() =>
      useDashboardPusher('domain-1', 'room-1', {}),
    )
    const pusher = pusherInstances[0]
    unmount()
    expect(pusher.channels.size).toBe(0)
    expect(pusher.disconnect).toHaveBeenCalled()
  })

  it('re-reads on a timer, faster while disconnected, because a lost publish never arrives', () => {
    vi.useFakeTimers()
    try {
      const onPoll = vi.fn()
      renderHook(() => useDashboardPusher('domain-1', undefined, { onPoll }))
      const pusher = pusherInstances[0]

      act(() => vi.advanceTimersByTime(POLL_DISCONNECTED_MS))
      expect(onPoll).toHaveBeenCalledTimes(1)

      act(() => pusher.emitConnection('connected'))
      onPoll.mockClear()
      act(() => vi.advanceTimersByTime(POLL_CONNECTED_MS - 1))
      expect(onPoll).not.toHaveBeenCalled()
      act(() => vi.advanceTimersByTime(1))
      expect(onPoll).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
