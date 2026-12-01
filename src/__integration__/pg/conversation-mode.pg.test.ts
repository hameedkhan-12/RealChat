import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { onGetConversationMode } from '@/actions/conversation'
import { uid, seedDomain, seedUser, seedDomainMember, seedCustomer, seedRoom, cleanup } from './seed'

describe('conversation mode tenant isolation (real PostgreSQL)', () => {
  beforeEach(() => { vi.clearAllMocks() })
  afterEach(async () => { await cleanup() })

  it('authorized domain member can read the mode', async () => {
    const domain = await seedDomain()
    const { id: userId, clerkId } = await seedUser()
    await seedDomainMember({ domainId: domain.id, userId, role: 'AGENT' })
    const customer = await seedCustomer({ domainId: domain.id })
    const room = await seedRoom({ id: uid(), domainId: domain.id, customerId: customer.id, status: 'LIVE' })

    vi.mocked(currentUser).mockResolvedValue({ id: clerkId } as any)
    const mode = await onGetConversationMode(room.id)
    expect(mode).toMatchObject({ live: true, status: 'LIVE' })
  })

  it('another tenant cannot read a known room id', async () => {
    const domainA = await seedDomain()
    const domainB = await seedDomain()
    const { id: userIdA, clerkId: clerkIdA } = await seedUser()
    const { id: userIdB, clerkId: clerkIdB } = await seedUser()
    await seedDomainMember({ domainId: domainA.id, userId: userIdA, role: 'AGENT' })
    await seedDomainMember({ domainId: domainB.id, userId: userIdB, role: 'AGENT' })
    const customer = await seedCustomer({ domainId: domainA.id })
    const room = await seedRoom({ id: uid(), domainId: domainA.id, customerId: customer.id, status: 'LIVE' })

    vi.mocked(currentUser).mockResolvedValue({ id: clerkIdB } as any)
    await expect(onGetConversationMode(room.id)).rejects.toThrow()
  })

  it('rejects a missing room', async () => {
    const domain = await seedDomain()
    const { id: userId, clerkId } = await seedUser()
    await seedDomainMember({ domainId: domain.id, userId, role: 'AGENT' })

    vi.mocked(currentUser).mockResolvedValue({ id: clerkId } as any)
    await expect(onGetConversationMode(uid())).rejects.toThrow()
  })
})