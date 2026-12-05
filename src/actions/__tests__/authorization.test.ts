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
    availabilityRule: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), createMany: vi.fn(), update: vi.fn(), delete: vi.fn() },
    availabilityException: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    $transaction: vi.fn(async (cb) => cb({})),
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
  onDeleteAvailabilityRule,
  onSetAvailabilityException,
  onSetAvailabilityRule,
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

describe('availability authorization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    signIn()
    ;(client.availabilityRule.findFirst as any).mockResolvedValue(null)
    ;(client.availabilityRule.create as any).mockResolvedValue({ id: 'rule-1' })
    ;(client.availabilityException.findFirst as any).mockResolvedValue(null)
    ;(client.availabilityException.create as any).mockResolvedValue({ id: 'exc-1' })
  })

  describe('OWNER', () => {
    beforeEach(() => setMemberships({ [DOMAIN_A]: 'OWNER' }))

    it('can create an availability rule', async () => {
      const res = await onSetAvailabilityRule(DOMAIN_A, 1, 540, 1020)
      expect(res.ok).toBe(true)
      expect(client.availabilityRule.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ domainId: DOMAIN_A, weekday: 1 }) })
      )
    })

    it('can delete an availability rule', async () => {
      ;(client.availabilityRule.findFirst as any).mockResolvedValue({ id: 'rule-1', domainId: DOMAIN_A, weekday: 1 })
      const res = await onDeleteAvailabilityRule(DOMAIN_A, 1)
      expect(res.ok).toBe(true)
      expect(client.availabilityRule.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ domainId: DOMAIN_A, weekday: 1 }) })
      )
      expect(client.availabilityRule.delete).toHaveBeenCalledWith({ where: { id: 'rule-1' } })
    })

    it('can set an availability exception', async () => {
      const res = await onSetAvailabilityException(DOMAIN_A, '2026-12-24', true)
      expect(res.ok).toBe(true)
      expect(client.availabilityException.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ domainId: DOMAIN_A, closed: true }) })
      )
    })
  })

  describe('AGENT', () => {
    beforeEach(() => setMemberships({ [DOMAIN_A]: 'AGENT' }))

    it('cannot create an availability rule', async () => {
      await expect(onSetAvailabilityRule(DOMAIN_A, 1, 540, 1020)).rejects.toThrow('FORBIDDEN')
      expect(client.availabilityRule.create).not.toHaveBeenCalled()
      expect(client.availabilityRule.update).not.toHaveBeenCalled()
    })

    it('cannot delete an availability rule', async () => {
      await expect(onDeleteAvailabilityRule(DOMAIN_A, 1)).rejects.toThrow('FORBIDDEN')
      expect(client.availabilityRule.delete).not.toHaveBeenCalled()
    })

    it('cannot set an availability exception', async () => {
      await expect(onSetAvailabilityException(DOMAIN_A, '2026-12-24', true)).rejects.toThrow('FORBIDDEN')
      expect(client.availabilityException.create).not.toHaveBeenCalled()
      expect(client.availabilityException.update).not.toHaveBeenCalled()
    })
  })

  describe('unauthenticated', () => {
    beforeEach(() => {
      signOut()
      setMemberships({ [DOMAIN_A]: 'OWNER' })
    })

    it('cannot create, delete, or set availability', async () => {
      await expect(onSetAvailabilityRule(DOMAIN_A, 1, 540, 1020)).rejects.toThrow('UNAUTHORIZED')
      await expect(onDeleteAvailabilityRule(DOMAIN_A, 1)).rejects.toThrow('UNAUTHORIZED')
      await expect(onSetAvailabilityException(DOMAIN_A, '2026-12-24', true)).rejects.toThrow('UNAUTHORIZED')
      expect(client.availabilityRule.create).not.toHaveBeenCalled()
      expect(client.availabilityRule.delete).not.toHaveBeenCalled()
      expect(client.availabilityException.create).not.toHaveBeenCalled()
    })
  })

  describe('cross-domain isolation', () => {
    beforeEach(() => setMemberships({ [DOMAIN_A]: 'OWNER' }))

    it('rejects a user from another domain', async () => {
      await expect(onSetAvailabilityRule(DOMAIN_B, 1, 540, 1020)).rejects.toThrow('FORBIDDEN')
      await expect(onDeleteAvailabilityRule(DOMAIN_B, 1)).rejects.toThrow('FORBIDDEN')
      await expect(onSetAvailabilityException(DOMAIN_B, '2026-12-24', true)).rejects.toThrow('FORBIDDEN')
      expect(client.availabilityRule.create).not.toHaveBeenCalled()
      expect(client.availabilityRule.delete).not.toHaveBeenCalled()
      expect(client.availabilityException.create).not.toHaveBeenCalled()
    })

    it('scopes rule deletion to the authorized domain', async () => {
      // A rule with the same weekday exists in another tenant; the query must
      // never match it because domainId is part of the lookup.
      ;(client.availabilityRule.findFirst as any).mockImplementation(async ({ where }: any) =>
        where.domainId === DOMAIN_A ? null : { id: 'foreign-rule', domainId: DOMAIN_B, weekday: 1 }
      )
      const res = await onDeleteAvailabilityRule(DOMAIN_A, 1)
      expect(res.ok).toBe(true)
      expect(client.availabilityRule.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ domainId: DOMAIN_A, weekday: 1 }) })
      )
      expect(client.availabilityRule.delete).not.toHaveBeenCalled()
    })

    it('scopes exceptions to the authorized domain', async () => {
      ;(client.availabilityException.findFirst as any).mockImplementation(async ({ where }: any) =>
        where.domainId === DOMAIN_A ? null : { id: 'foreign-exc', domainId: DOMAIN_B }
      )
      const res = await onSetAvailabilityException(DOMAIN_A, '2026-12-24', true)
      expect(res.ok).toBe(true)
      expect(client.availabilityException.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ domainId: DOMAIN_A }) })
      )
      expect(client.availabilityException.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ domainId: DOMAIN_A }) })
      )
      expect(client.availabilityException.update).not.toHaveBeenCalled()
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
