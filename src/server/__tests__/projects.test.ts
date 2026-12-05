import { describe, it, expect, vi, beforeEach } from 'vitest'
import { client } from '@/lib/prisma'
import { findActiveProjectByAnswer, getActivePublicProjects } from '@/server/projects'

vi.mock('@/lib/prisma', () => ({
  client: {
    realEstateProject: {
      findMany: vi.fn(),
    },
  },
}))

const DOMAIN_A = 'domain-a'
const DOMAIN_B = 'domain-b'

const project = {
  id: 'project-1',
  name: 'Al Sana Heights',
  slug: 'al-sana-heights',
  aliases: ['السنہ ہائٹس', 'al sana heights'],
}

describe('findActiveProjectByAnswer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(client.realEstateProject.findMany as any).mockResolvedValue([project])
  })

  it('matches the project name case-insensitively with collapsed whitespace', async () => {
    const match = await findActiveProjectByAnswer(DOMAIN_A, '  al   SANA heights ')
    expect(match).toEqual({
      id: 'project-1',
      name: 'Al Sana Heights',
      slug: 'al-sana-heights',
    })
  })

  it('matches the slug', async () => {
    const match = await findActiveProjectByAnswer(DOMAIN_A, 'al-sana-heights')
    expect(match?.id).toBe('project-1')
  })

  it('matches a configured Urdu alias', async () => {
    const match = await findActiveProjectByAnswer(DOMAIN_A, 'السنہ ہائٹس')
    expect(match?.id).toBe('project-1')
  })

  it('matches a configured Roman Urdu alias', async () => {
    const match = await findActiveProjectByAnswer(DOMAIN_A, 'Al Sana Heights')
    expect(match?.id).toBe('project-1')
  })

  it('only queries active, public projects in the authorized domain', async () => {
    await findActiveProjectByAnswer(DOMAIN_A, 'anything')
    expect(client.realEstateProject.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { domainId: DOMAIN_A, status: 'ACTIVE', isPublic: true },
      })
    )
  })

  it('never matches a project owned by another tenant', async () => {
    ;(client.realEstateProject.findMany as any).mockResolvedValue([])
    const match = await findActiveProjectByAnswer(DOMAIN_B, 'Al Sana Heights')
    expect(match).toBeNull()
  })

  it('returns null for empty answers', async () => {
    const match = await findActiveProjectByAnswer(DOMAIN_A, '   ')
    expect(match).toBeNull()
    expect(client.realEstateProject.findMany).not.toHaveBeenCalled()
  })

  it('returns null when the answer is unknown', async () => {
    const match = await findActiveProjectByAnswer(DOMAIN_A, 'Some Other Project')
    expect(match).toBeNull()
  })
})

describe('getActivePublicProjects', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns only active, public projects for the domain', async () => {
    ;(client.realEstateProject.findMany as any).mockResolvedValue([
      { id: 'project-1', name: 'Al Sana Heights', slug: 'al-sana-heights' },
    ])

    const projects = await getActivePublicProjects(DOMAIN_A)
    expect(projects).toHaveLength(1)
    expect(client.realEstateProject.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { domainId: DOMAIN_A, status: 'ACTIVE', isPublic: true },
      })
    )
  })
})
