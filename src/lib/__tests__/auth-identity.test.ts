import { beforeEach, describe, expect, it, vi } from 'vitest'
import { auth, currentUser } from '@clerk/nextjs/server'

const { client } = vi.hoisted(() => ({
  client: { user: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() } },
}))
vi.mock('@/lib/prisma', () => ({ client }))

import { getClerkUserId, requireUser } from '@/lib/auth'

describe('signed-in identity', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(auth).mockResolvedValue({ userId: null } as any)
    vi.mocked(currentUser).mockResolvedValue(null)
  })

  it('reads the id from the session token without fetching the Clerk profile', async () => {
    vi.mocked(auth).mockResolvedValue({ userId: 'clerk_1' } as any)
    expect(await getClerkUserId()).toBe('clerk_1')
    expect(currentUser).not.toHaveBeenCalled()
  })

  it('falls back to currentUser where no session middleware ran', async () => {
    vi.mocked(auth).mockRejectedValue(new Error('no request'))
    vi.mocked(currentUser).mockResolvedValue({ id: 'clerk_2' } as any)
    expect(await getClerkUserId()).toBe('clerk_2')
  })

  it('requireUser skips the profile fetch for a known user', async () => {
    vi.mocked(auth).mockResolvedValue({ userId: 'clerk_1' } as any)
    client.user.findUnique.mockResolvedValue({ id: 'u1', clerkId: 'clerk_1', email: 'a@b.c' })
    const res = await requireUser()
    expect(res.user.id).toBe('u1')
    expect(res.clerkId).toBe('clerk_1')
    expect(currentUser).not.toHaveBeenCalled()
  })

  it('requireUser creates the local user on first sight from the Clerk profile', async () => {
    vi.mocked(auth).mockResolvedValue({ userId: 'clerk_3' } as any)
    client.user.findUnique.mockResolvedValue(null)
    vi.mocked(currentUser).mockResolvedValue({
      id: 'clerk_3',
      fullName: 'Hina',
      primaryEmailAddress: { emailAddress: 'hina@example.com' },
    } as any)
    client.user.create.mockResolvedValue({ id: 'u3', clerkId: 'clerk_3', email: 'hina@example.com' })
    const res = await requireUser()
    expect(res.user.id).toBe('u3')
    expect(client.user.create).toHaveBeenCalledWith({
      data: { clerkId: 'clerk_3', fullname: 'Hina', email: 'hina@example.com', type: 'owner' },
    })
  })

  it('requireUser rejects when nobody is signed in', async () => {
    await expect(requireUser()).rejects.toThrow()
  })
})
