import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => {
  const mockClient: any = {
    user: { findUnique: vi.fn(), create: vi.fn() },
    domain: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    domainMember: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), delete: vi.fn() },
    chatRoom: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    chatMessage: { create: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
    customer: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    customerResponses: { create: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
    booking: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), delete: vi.fn(), count: vi.fn() },
    flowStep: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    helpDesk: { findMany: vi.fn(), create: vi.fn() },
    filterQuestions: { findMany: vi.fn(), create: vi.fn() },
    availabilityRule: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), createMany: vi.fn(), update: vi.fn(), delete: vi.fn(), deleteMany: vi.fn() },
    availabilityException: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), createMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), delete: vi.fn(), deleteMany: vi.fn() },
    $transaction: vi.fn(async (cb) => cb(mockClient)),
  }
  return { client: mockClient }
})

vi.mock('@clerk/nextjs/server', () => ({
  currentUser: vi.fn(() => Promise.resolve(null)),
  clerkClient: vi.fn(() => Promise.resolve({ users: { updateUser: vi.fn() } })),
}))

import { client } from '@/lib/prisma'
import { currentUser } from '@clerk/nextjs/server'
import {
  onChatBotImageUpdate,
  onCreateFilterQuestions,
  onAddAvailabilityExceptions,
  onGetAvailability,
  onRemoveAvailabilityExceptions,
  onSaveAvailability,
} from '@/actions/settings'
import { onGetDomainChatRooms } from '@/actions/conversation'
import { onBookNewAppointment } from '@/actions/appointment'

const USER_ID = 'user-1'
const DOMAIN_A = 'domain-a'
const DOMAIN_B = 'domain-b'

function signIn() {
  ;(currentUser as any).mockResolvedValue({ id: 'clerk-1', email: 'test@test.com' })
  ;(client.user.findUnique as any).mockResolvedValue({ id: USER_ID })
}

function signOut() {
  ;(currentUser as any).mockResolvedValue(null)
}

/** Membership lookup is domain-aware so cross-tenant calls fail exactly as they
 *  would against the real database. */
function setMemberships(roles: Record<string, 'OWNER' | 'AGENT'>) {
  ;(client.domainMember.findUnique as any).mockImplementation(async ({ where }: any) => {
    const { domainId, userId } = where.domainId_userId
    const role = roles[domainId]
    return role ? { id: `m-${domainId}`, domainId, userId, role } : null
  })
}

const VALID_SAVE = {
  settings: { slotMinutes: 30, bufferMinutes: 0, minNoticeHours: 2, maxDaysAhead: 30, timezone: 'Asia/Karachi' },
  days: [
    { weekday: 1, intervals: [{ startMinute: 540, endMinute: 1020 }] },
    // Friday split around a prayer break
    { weekday: 5, intervals: [{ startMinute: 540, endMinute: 750 }, { startMinute: 870, endMinute: 1080 }] },
  ],
}

describe('availability authorization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    signIn()
    ;(client.domain.findUnique as any).mockResolvedValue({
      slotMinutes: 30,
      bufferMinutes: 0,
      minNoticeHours: 2,
      maxDaysAhead: 30,
      timezone: 'Asia/Karachi',
      availabilityConfigured: true,
    })
    ;(client.availabilityRule.findMany as any).mockResolvedValue([])
    ;(client.availabilityException.findMany as any).mockResolvedValue([])
  })

  describe('OWNER', () => {
    beforeEach(() => setMemberships({ [DOMAIN_A]: 'OWNER' }))

    it('saves hours and booking rules atomically, replacing the old rules', async () => {
      const res = await onSaveAvailability(DOMAIN_A, VALID_SAVE)
      expect(res.ok).toBe(true)
      expect(client.$transaction).toHaveBeenCalledTimes(1)
      expect(client.domain.update).toHaveBeenCalledWith({
        where: { id: DOMAIN_A },
        data: expect.objectContaining({ slotMinutes: 30, timezone: 'Asia/Karachi', availabilityConfigured: true }),
      })
      expect(client.availabilityRule.deleteMany).toHaveBeenCalledWith({ where: { domainId: DOMAIN_A } })
      expect(client.availabilityRule.createMany).toHaveBeenCalledWith({
        data: [
          { domainId: DOMAIN_A, weekday: 1, startMinute: 540, endMinute: 1020 },
          { domainId: DOMAIN_A, weekday: 5, startMinute: 540, endMinute: 750 },
          { domainId: DOMAIN_A, weekday: 5, startMinute: 870, endMinute: 1080 },
        ],
      })
    })

    it('can save an all-closed week (no rules are created)', async () => {
      const res = await onSaveAvailability(DOMAIN_A, { settings: VALID_SAVE.settings, days: [] })
      expect(res.ok).toBe(true)
      expect(client.availabilityRule.deleteMany).toHaveBeenCalled()
      expect(client.availabilityRule.createMany).not.toHaveBeenCalled()
    })

    it('rejects invalid input without touching the database', async () => {
      const overlap = {
        ...VALID_SAVE,
        days: [{ weekday: 1, intervals: [{ startMinute: 540, endMinute: 780 }, { startMinute: 720, endMinute: 900 }] }],
      }
      const res = await onSaveAvailability(DOMAIN_A, overlap)
      expect(res).toMatchObject({ ok: false, error: 'VALIDATION' })
      expect(client.$transaction).not.toHaveBeenCalled()
    })

    it('blocks dates idempotently', async () => {
      const res = await onAddAvailabilityExceptions(DOMAIN_A, ['2026-12-24', '2026-12-24', '2026-12-25'])
      expect(res.ok).toBe(true)
      const call = (client.availabilityException.createMany as any).mock.calls[0][0]
      expect(call.skipDuplicates).toBe(true)
      expect(call.data).toHaveLength(2)
      expect(call.data.every((row: any) => row.domainId === DOMAIN_A && row.closed === true)).toBe(true)
    })

    it('rejects malformed dates', async () => {
      const res = await onAddAvailabilityExceptions(DOMAIN_A, ['2026-02-30'])
      expect(res).toMatchObject({ ok: false, error: 'VALIDATION' })
      expect(client.availabilityException.createMany).not.toHaveBeenCalled()
    })

    it('scopes exception removal to the authorized domain', async () => {
      const id = '3f2b6f6e-8d52-4c43-9c1a-6a1f0b1a2c3d'
      const res = await onRemoveAvailabilityExceptions(DOMAIN_A, [id])
      expect(res.ok).toBe(true)
      expect(client.availabilityException.deleteMany).toHaveBeenCalledWith({
        where: { domainId: DOMAIN_A, id: { in: [id] } },
      })
    })

    it('reports canEdit and falls back to defaults only before the first save', async () => {
      ;(client.domain.findUnique as any).mockResolvedValue({
        slotMinutes: 30, bufferMinutes: 0, minNoticeHours: 2, maxDaysAhead: 30, timezone: 'UTC', availabilityConfigured: false,
      })
      const fresh = await onGetAvailability(DOMAIN_A)
      expect(fresh.ok && fresh.data.canEdit).toBe(true)
      expect(fresh.ok && fresh.data.rules).toHaveLength(5)

      ;(client.domain.findUnique as any).mockResolvedValue({
        slotMinutes: 30, bufferMinutes: 0, minNoticeHours: 2, maxDaysAhead: 30, timezone: 'UTC', availabilityConfigured: true,
      })
      const closed = await onGetAvailability(DOMAIN_A)
      expect(closed.ok && closed.data.rules).toEqual([])
    })
  })

  describe('AGENT', () => {
    beforeEach(() => setMemberships({ [DOMAIN_A]: 'AGENT' }))

    it('can read availability but is told it cannot edit', async () => {
      const res = await onGetAvailability(DOMAIN_A)
      expect(res.ok && res.data.canEdit).toBe(false)
    })

    it('cannot save, block or unblock', async () => {
      expect(await onSaveAvailability(DOMAIN_A, VALID_SAVE)).toMatchObject({ ok: false, error: 'FORBIDDEN' })
      expect(await onAddAvailabilityExceptions(DOMAIN_A, ['2026-12-24'])).toMatchObject({ ok: false, error: 'FORBIDDEN' })
      expect(
        await onRemoveAvailabilityExceptions(DOMAIN_A, ['3f2b6f6e-8d52-4c43-9c1a-6a1f0b1a2c3d'])
      ).toMatchObject({ ok: false, error: 'FORBIDDEN' })
      expect(client.$transaction).not.toHaveBeenCalled()
      expect(client.availabilityException.deleteMany).not.toHaveBeenCalled()
    })
  })

  describe('unauthenticated', () => {
    beforeEach(() => {
      signOut()
      setMemberships({ [DOMAIN_A]: 'OWNER' })
    })

    it('cannot read or change availability', async () => {
      expect(await onGetAvailability(DOMAIN_A)).toMatchObject({ ok: false, error: 'UNAUTHORIZED' })
      expect(await onSaveAvailability(DOMAIN_A, VALID_SAVE)).toMatchObject({ ok: false, error: 'UNAUTHORIZED' })
      expect(client.$transaction).not.toHaveBeenCalled()
    })
  })

  describe('cross-domain isolation', () => {
    beforeEach(() => setMemberships({ [DOMAIN_A]: 'OWNER' }))

    it('rejects a user from another domain', async () => {
      expect(await onGetAvailability(DOMAIN_B)).toMatchObject({ ok: false, error: 'FORBIDDEN' })
      expect(await onSaveAvailability(DOMAIN_B, VALID_SAVE)).toMatchObject({ ok: false, error: 'FORBIDDEN' })
      expect(await onAddAvailabilityExceptions(DOMAIN_B, ['2026-12-24'])).toMatchObject({ ok: false, error: 'FORBIDDEN' })
      expect(client.$transaction).not.toHaveBeenCalled()
      expect(client.availabilityRule.deleteMany).not.toHaveBeenCalled()
    })
  })
})

describe('audited OWNER-only settings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    signIn()
    ;(client.domain.update as any).mockResolvedValue({ id: DOMAIN_A })
    ;(client.filterQuestions.create as any).mockResolvedValue({ id: 'fq-1' })
  })

  it('AGENT cannot update the chatbot image', async () => {
    setMemberships({ [DOMAIN_A]: 'AGENT' })
    await expect(onChatBotImageUpdate(DOMAIN_A, 'icon-uuid')).rejects.toThrow('FORBIDDEN')
    expect(client.domain.update).not.toHaveBeenCalled()
  })

  it('OWNER can update the chatbot image', async () => {
    setMemberships({ [DOMAIN_A]: 'OWNER' })
    const res = await onChatBotImageUpdate(DOMAIN_A, 'icon-uuid')
    expect(res.ok).toBe(true)
    expect(client.domain.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: DOMAIN_A } })
    )
  })

  it('AGENT cannot create a filter question', async () => {
    setMemberships({ [DOMAIN_A]: 'AGENT' })
    await expect(onCreateFilterQuestions(DOMAIN_A, 'What is your budget?')).rejects.toThrow('FORBIDDEN')
    expect(client.filterQuestions.create).not.toHaveBeenCalled()
  })

  it('OWNER can create a filter question', async () => {
    setMemberships({ [DOMAIN_A]: 'OWNER' })
    const res = await onCreateFilterQuestions(DOMAIN_A, 'What is your budget?')
    expect(res.ok).toBe(true)
    expect(client.filterQuestions.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ domainId: DOMAIN_A }) })
    )
  })
})

describe('legitimate AGENT operations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    signIn()
    setMemberships({ [DOMAIN_A]: 'AGENT' })
  })

  it('AGENT can list conversations for their domain', async () => {
    ;(client.chatRoom.findMany as any).mockResolvedValue([])
    const res = await onGetDomainChatRooms(DOMAIN_A)
    expect(res.ok).toBe(true)
    expect(client.chatRoom.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ domainId: DOMAIN_A }) })
    )
  })

  it('AGENT can book an appointment for a customer in their domain', async () => {
    ;(client.customer.findFirst as any).mockResolvedValue({ id: 'customer-1', domainId: DOMAIN_A })
    ;(client.booking.create as any).mockResolvedValue({ id: 'booking-1' })
    const res = await onBookNewAppointment(
      DOMAIN_A,
      'customer-1',
      '10:00',
      '2026-12-05',
      'visitor@example.com'
    )
    expect(res.ok).toBe(true)
    expect(client.customer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'customer-1', domainId: DOMAIN_A }) })
    )
    expect(client.booking.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ domainId: DOMAIN_A, customerId: 'customer-1' }) })
    )
  })

  it('AGENT cannot book an appointment for another domain customer', async () => {
    ;(client.customer.findFirst as any).mockResolvedValue(null)
    const res = await onBookNewAppointment(
      DOMAIN_A,
      'foreign-customer',
      '10:00',
      '2026-12-05',
      'visitor@example.com'
    )
    // The action wrapper preserves the existing nested return contract.
    expect(res.ok).toBe(true)
    expect((res as any).data).toMatchObject({ ok: false, status: 403 })
    expect(client.booking.create).not.toHaveBeenCalled()
  })
})
