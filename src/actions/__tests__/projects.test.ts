import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => {
  const mockClient: any = {
    user: { findUnique: vi.fn(), create: vi.fn() },
    domainMember: { findUnique: vi.fn(), findMany: vi.fn() },
    realEstateProject: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    $transaction: vi.fn(async (cb: any) => cb(mockClient)),
  }
  return { client: mockClient }
})

vi.mock('@/server/units', () => ({ unitSummaryByProject: vi.fn(async () => new Map()) }))
vi.mock('@clerk/nextjs/server', () => ({
  currentUser: vi.fn(() => Promise.resolve(null)),
  clerkClient: vi.fn(() => Promise.resolve({ users: { updateUser: vi.fn() } })),
}))

import { client } from '@/lib/prisma'
import { currentUser } from '@clerk/nextjs/server'
import {
  onArchiveRealEstateProject,
  onCreateRealEstateProject,
  onGetRealEstateProjects,
  onRestoreRealEstateProject,
  onUpdateRealEstateProject,
} from '@/actions/projects'

const DOMAIN_A = 'domain-a'
const DOMAIN_B = 'domain-b'

const VALID_INPUT = {
  name: 'Al Sana Heights',
  type: 'RESIDENTIAL' as const,
  status: 'ACTIVE' as const,
  isPublic: true,
  aliases: [],
}

function signIn() {
  ;(currentUser as any).mockResolvedValue({ id: 'clerk-1', email: 'owner@example.com' })
  ;(client.user.findUnique as any).mockResolvedValue({ id: 'user-1' })
}

function signOut() {
  ;(currentUser as any).mockResolvedValue(null)
}

function setMemberships(roles: Record<string, 'OWNER' | 'AGENT'>) {
  ;(client.domainMember.findUnique as any).mockImplementation(async ({ where }: any) => {
    const { domainId, userId } = where.domainId_userId
    const role = roles[domainId]
    return role ? { id: `m-${domainId}`, domainId, userId, role } : null
  })
}

describe('real-estate project authorization and validation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    signIn()
    ;(client.realEstateProject.findFirst as any).mockResolvedValue(null)
    ;(client.realEstateProject.create as any).mockResolvedValue({ id: 'project-1' })
    ;(client.realEstateProject.update as any).mockResolvedValue({ id: 'project-1' })
  })

  it('rejects unauthenticated access', async () => {
    signOut()
    const res = await onGetRealEstateProjects(DOMAIN_A)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toBe('UNAUTHORIZED')
    expect(client.realEstateProject.findMany).not.toHaveBeenCalled()
  })

  it('lets an AGENT view projects scoped to the domain', async () => {
    setMemberships({ [DOMAIN_A]: 'AGENT' })
    ;(client.realEstateProject.findMany as any).mockResolvedValue([])

    const res = await onGetRealEstateProjects(DOMAIN_A)
    expect(res.ok).toBe(true)
    expect(client.realEstateProject.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { domainId: DOMAIN_A },
      })
    )
  })

  it('forbids an AGENT from creating a project', async () => {
    setMemberships({ [DOMAIN_A]: 'AGENT' })
    const res = await onCreateRealEstateProject(DOMAIN_A, VALID_INPUT)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toBe('FORBIDDEN')
    expect(client.realEstateProject.create).not.toHaveBeenCalled()
  })

  it('creates a domain-scoped project with a derived slug for an OWNER', async () => {
    setMemberships({ [DOMAIN_A]: 'OWNER' })
    const res = await onCreateRealEstateProject(DOMAIN_A, VALID_INPUT)

    expect(res.ok).toBe(true)
    expect(client.realEstateProject.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          domainId: DOMAIN_A,
          name: 'Al Sana Heights',
          slug: 'al-sana-heights',
          status: 'ACTIVE',
        }),
      })
    )
  })

  it('rejects a duplicate project name within the domain', async () => {
    setMemberships({ [DOMAIN_A]: 'OWNER' })
    ;(client.realEstateProject.findFirst as any).mockResolvedValue({ id: 'existing' })

    const res = await onCreateRealEstateProject(DOMAIN_A, VALID_INPUT)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error).toBe('PROJECT_NAME_EXISTS')
      expect(res.status).toBe(409)
    }
    expect(client.realEstateProject.create).not.toHaveBeenCalled()
  })

  it('rejects a duplicate slug within the domain but allows it in another domain', async () => {
    setMemberships({ [DOMAIN_A]: 'OWNER' })
    ;(client.realEstateProject.findFirst as any).mockImplementation(async ({ where }: any) => {
      if (where.slug) return { id: 'existing' }
      return null
    })

    const res = await onCreateRealEstateProject(DOMAIN_A, {
      ...VALID_INPUT,
      slug: 'al-sana-heights',
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toBe('PROJECT_SLUG_EXISTS')

    // A different tenant has its own namespace.
    setMemberships({ [DOMAIN_B]: 'OWNER' })
    ;(client.realEstateProject.findFirst as any).mockResolvedValue(null)
    const other = await onCreateRealEstateProject(DOMAIN_B, {
      ...VALID_INPUT,
      slug: 'al-sana-heights',
    })
    expect(other.ok).toBe(true)
  })

  it('rejects an invalid project payload before writing', async () => {
    setMemberships({ [DOMAIN_A]: 'OWNER' })
    const res = await onCreateRealEstateProject(DOMAIN_A, {
      ...VALID_INPUT,
      name: '   ',
    })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error).toBe('VALIDATION')
      expect(res.issues?.some((i) => i.path === 'name')).toBe(true)
    }
    expect(client.realEstateProject.create).not.toHaveBeenCalled()
  })

  it('rejects an invalid slug format', async () => {
    setMemberships({ [DOMAIN_A]: 'OWNER' })
    const res = await onCreateRealEstateProject(DOMAIN_A, {
      ...VALID_INPUT,
      slug: 'Not A Slug!',
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toBe('VALIDATION')
    expect(client.realEstateProject.create).not.toHaveBeenCalled()
  })

  it('cannot update a project from another domain', async () => {
    setMemberships({ [DOMAIN_A]: 'OWNER' })
    ;(client.realEstateProject.findFirst as any).mockResolvedValue(null)

    const res = await onUpdateRealEstateProject(DOMAIN_A, 'project-from-b', VALID_INPUT)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toBe('FORBIDDEN')
    expect(client.realEstateProject.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'project-from-b', domainId: DOMAIN_A }),
      })
    )
    expect(client.realEstateProject.update).not.toHaveBeenCalled()
  })

  it('archives rather than deletes so history and associations survive', async () => {
    setMemberships({ [DOMAIN_A]: 'OWNER' })
    ;(client.realEstateProject.findFirst as any).mockResolvedValue({ id: 'project-1' })

    const res = await onArchiveRealEstateProject(DOMAIN_A, 'project-1')
    expect(res.ok).toBe(true)
    expect(client.realEstateProject.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'project-1' },
        data: { status: 'ARCHIVED' },
      })
    )
    expect(client.realEstateProject.delete).not.toHaveBeenCalled()
  })

  it('restores an archived project to DRAFT (not ACTIVE)', async () => {
    setMemberships({ [DOMAIN_A]: 'OWNER' })
    ;(client.realEstateProject.findFirst as any).mockResolvedValue({ id: 'project-1' })

    const res = await onRestoreRealEstateProject(DOMAIN_A, 'project-1')
    expect(res.ok).toBe(true)
    expect(client.realEstateProject.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'project-1' },
        data: { status: 'DRAFT' },
      })
    )
  })

  it('deduplicates aliases case-insensitively', async () => {
    setMemberships({ [DOMAIN_A]: 'OWNER' })
    await onCreateRealEstateProject(DOMAIN_A, {
      ...VALID_INPUT,
      aliases: ['السنہ ہائٹس', 'السنہ ہائٹس', 'Al Sana'],
    })
    expect(client.realEstateProject.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          aliases: ['السنہ ہائٹس', 'Al Sana'],
        }),
      })
    )
  })
})
