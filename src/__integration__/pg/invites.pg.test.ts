import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { hashToken } from '@/lib/session'
import { POST as acceptInvite } from '@/app/api/agent/invite/accept/route'
import { POST as createInvite } from '@/app/api/agent/invite/create/route'
import { uid, seedDomain, seedUser, seedDomainMember, cleanup } from './seed'

describe('agent invitation security (real PostgreSQL)', () => {
  beforeEach(() => { vi.clearAllMocks() })
  afterEach(async () => { await cleanup() })

  it('rejects an invalid domain UUID at create time', async () => {
    const { id: userId, clerkId } = await seedUser()
    vi.mocked(currentUser).mockResolvedValue({ id: clerkId, primaryEmailAddress: { emailAddress: 'owner@example.com' } } as any)

    const req = new Request('http://localhost/api/agent/invite/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ domainId: 'not-a-uuid', email: 'agent@example.com' }),
    })
    const res = await createInvite(req)
    expect(res.status).toBe(400)
  })

  it('concurrent accept of the same invitation yields exactly one success', async () => {
    const domain = await seedDomain()
    const owner = await seedUser({ clerkId: 'clerk-owner', fullname: 'Owner' })
    await seedDomainMember({ domainId: domain.id, userId: owner.id, role: 'OWNER' })

    const inviteeClerkId = 'clerk-invitee'
    const inviteeEmail = 'invitee@example.com'
    const token = 'invite-token-123'
    const tokenHash = hashToken(token)

    await client.domainInvite.create({
      data: {
        id: uid(),
        domainId: domain.id,
        email: inviteeEmail,
        role: 'AGENT',
        tokenHash,
        expiresAt: new Date(Date.now() + 86400000),
      },
    })

    vi.mocked(currentUser).mockResolvedValue({
      id: inviteeClerkId,
      primaryEmailAddress: { emailAddress: inviteeEmail },
      fullName: 'Invitee',
    } as any)

    const makeReq = () =>
      new Request('http://localhost/api/agent/invite/accept', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      })

    const [r1, r2] = await Promise.all([acceptInvite(makeReq()), acceptInvite(makeReq())])
    const statuses = [r1.status, r2.status].sort()
    // Exactly one success. The loser is 409 when it loses the unique-membership
    // race, or 403 when it reads the invitation after the winner committed and
    // sees acceptedAt already set. Both are TOKEN_ALREADY_USED; never two wins.
    expect(statuses[0]).toBe(200)
    expect([403, 409]).toContain(statuses[1])
    const loser = r1.status === 200 ? r2 : r1
    await expect(loser.json()).resolves.toMatchObject({
      ok: false,
      error: 'TOKEN_ALREADY_USED',
    })

    const memberships = await client.domainMember.count({ where: { domainId: domain.id } })
    // Owner + exactly one invitee membership.
    expect(memberships).toBe(2)
  })
})