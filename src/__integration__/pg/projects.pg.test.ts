import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { hashToken } from '@/lib/session'
import { POST as message } from '@/app/api/widget/message/route'
import {
  onCreateRealEstateProject,
  onGetRealEstateProjects,
  onUpdateRealEstateProject,
  onArchiveRealEstateProject,
  onRestoreRealEstateProject,
} from '@/actions/projects'
import {
  onGetDomainChatRooms,
  onGetLeadQualification,
  onUpdateLeadQualification,
} from '@/actions/conversation'
import { getActivePublicProjects, findActiveProjectByAnswer } from '@/server/projects'
import { retrieveKnowledge } from '@/server/knowledge-retrieval'
import {
  uid,
  seedDomain,
  seedUser,
  seedDomainMember,
  seedCustomer,
  seedRoom,
  seedFlowStep,
  seedProject,
  seedKnowledgeItem,
  cleanup,
} from './seed'

vi.mock('@clerk/nextjs/server', () => ({ currentUser: vi.fn(() => Promise.resolve(null)) }))

function setClerk(clerkId: string | null) {
  vi.mocked(currentUser).mockResolvedValue(clerkId ? ({ id: clerkId } as any) : null)
}

async function ownerOf(domainName = 'Domain') {
  const domain = await seedDomain({ name: domainName })
  const user = await seedUser()
  await seedDomainMember({ domainId: domain.id, userId: user.id, role: 'OWNER' })
  return { domain, user }
}

function projectInput(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Al Sana Heights',
    type: 'RESIDENTIAL' as const,
    status: 'ACTIVE' as const,
    isPublic: true,
    aliases: [],
    ...overrides,
  }
}

function makeReq(token: string, body: Record<string, unknown>) {
  return new Request('http://localhost/api/widget/message', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'sec-fetch-site': 'same-origin',
    },
    body: JSON.stringify(body),
  })
}

function answer(token: string, stepKey: string, value: unknown) {
  return message(makeReq(token, { kind: 'FLOW_ANSWER', stepKey, answer: value }))
}

describe('real-estate project management (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(async () => {
    await cleanup()
    await client.$disconnect()
  })

  it('lets an OWNER create a project and an AGENT read it', async () => {
    const { domain, user } = await ownerOf()
    setClerk(user.clerkId)

    const created = await onCreateRealEstateProject(domain.id, projectInput())
    expect(created.ok).toBe(true)

    const agent = await seedUser()
    await seedDomainMember({ domainId: domain.id, userId: agent.id, role: 'AGENT' })
    setClerk(agent.clerkId)

    const list = await onGetRealEstateProjects(domain.id)
    expect(list.ok).toBe(true)
    const projects = (list as any).data.projects
    expect(projects).toHaveLength(1)
    expect(projects[0]).toMatchObject({ name: 'Al Sana Heights', status: 'ACTIVE' })
  })

  it('forbids an AGENT from creating a project', async () => {
    const { domain } = await ownerOf()
    const agent = await seedUser()
    await seedDomainMember({ domainId: domain.id, userId: agent.id, role: 'AGENT' })
    setClerk(agent.clerkId)

    const res = await onCreateRealEstateProject(domain.id, projectInput())
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toBe('FORBIDDEN')
  })

  it('enforces slug uniqueness per domain but allows the same slug in another tenant', async () => {
    const { domain, user } = await ownerOf('Tenant A')
    await seedProject({ domainId: domain.id, name: 'Existing', slug: 'shared-slug' })
    setClerk(user.clerkId)

    const duplicate = await onCreateRealEstateProject(
      domain.id,
      projectInput({ name: 'Another', slug: 'shared-slug' })
    )
    expect(duplicate.ok).toBe(false)
    if (!duplicate.ok) expect(duplicate.error).toBe('PROJECT_SLUG_EXISTS')

    const other = await seedDomain({ name: 'Tenant B' })
    await seedDomainMember({ domainId: other.id, userId: user.id, role: 'OWNER' })
    const allowed = await onCreateRealEstateProject(
      other.id,
      projectInput({ name: 'Another', slug: 'shared-slug' })
    )
    expect(allowed.ok).toBe(true)
  })

  it('never lets one tenant update or archive another tenant’s project', async () => {
    const { domain: domainA, user: userA } = await ownerOf('Tenant A')
    const { domain: domainB } = await ownerOf('Tenant B')
    const foreign = await seedProject({
      domainId: domainB.id,
      name: 'Foreign Project',
      slug: 'foreign-project',
    })
    setClerk(userA.clerkId)

    const updated = await onUpdateRealEstateProject(
      domainA.id,
      foreign.id,
      projectInput({ name: 'Hijacked' })
    )
    expect(updated.ok).toBe(false)
    if (!updated.ok) expect(updated.error).toBe('FORBIDDEN')

    const archived = await onArchiveRealEstateProject(domainA.id, foreign.id)
    expect(archived.ok).toBe(false)

    const fresh = await client.realEstateProject.findUnique({ where: { id: foreign.id } })
    expect(fresh?.name).toBe('Foreign Project')
    expect(fresh?.status).toBe('ACTIVE')
  })

  it('archives instead of deleting, hides archived projects from the widget, and restores to draft', async () => {
    const { domain, user } = await ownerOf()
    setClerk(user.clerkId)
    const created = await onCreateRealEstateProject(domain.id, projectInput())
    expect(created.ok).toBe(true)
    const projectId = (created as any).data.project.id

    const archived = await onArchiveRealEstateProject(domain.id, projectId)
    expect(archived.ok).toBe(true)

    // Archived is not an active offering anywhere.
    expect(await getActivePublicProjects(domain.id)).toHaveLength(0)
    expect(await findActiveProjectByAnswer(domain.id, 'Al Sana Heights')).toBeNull()
    expect(await client.realEstateProject.findUnique({ where: { id: projectId } })).not.toBeNull()

    const restored = await onRestoreRealEstateProject(domain.id, projectId)
    expect(restored.ok).toBe(true)
    const fresh = await client.realEstateProject.findUnique({ where: { id: projectId } })
    expect(fresh?.status).toBe('DRAFT')
    // Restored projects still need an explicit activation.
    expect(await getActivePublicProjects(domain.id)).toHaveLength(0)
  })

  it('keeps non-public active projects out of the widget options', async () => {
    const { domain, user } = await ownerOf()
    setClerk(user.clerkId)
    await onCreateRealEstateProject(domain.id, projectInput({ isPublic: false }))

    expect(await getActivePublicProjects(domain.id)).toHaveLength(0)
    expect(await findActiveProjectByAnswer(domain.id, 'Al Sana Heights')).toBeNull()
  })
})

describe('project-aware knowledge retrieval (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(async () => {
    await cleanup()
    await client.$disconnect()
  })

  it('returns the selected project’s knowledge plus general knowledge, never another project or tenant', async () => {
    const domain = await seedDomain()
    const otherTenant = await seedDomain()
    const projectA = await seedProject({ domainId: domain.id, name: 'Al Sana', slug: 'al-sana' })
    const projectB = await seedProject({ domainId: domain.id, name: 'Gulberg', slug: 'gulberg' })

    await seedKnowledgeItem({
      domainId: domain.id,
      title: 'General',
      content: 'Apartments general company policy',
    })
    await seedKnowledgeItem({
      domainId: domain.id,
      projectId: projectA.id,
      title: 'Al Sana',
      content: 'Apartments at Al Sana project',
    })
    await seedKnowledgeItem({
      domainId: domain.id,
      projectId: projectB.id,
      title: 'Gulberg',
      content: 'Apartments at Gulberg project',
    })
    await seedKnowledgeItem({
      domainId: otherTenant.id,
      title: 'Other tenant',
      content: 'Apartments from another tenant',
    })

    const result = await retrieveKnowledge({
      domainId: domain.id,
      question: 'apartments',
      projectId: projectA.id,
    })

    const titles = result.candidates.map((c) => c.title).sort()
    expect(titles).toEqual(['Al Sana', 'General'])
    expect(titles).not.toContain('Gulberg')
    expect(titles).not.toContain('Other tenant')
  })

  it('drops a project’s knowledge as soon as it is archived, and still excludes other projects', async () => {
    const domain = await seedDomain()
    const projectA = await seedProject({ domainId: domain.id, name: 'Al Sana', slug: 'al-sana' })
    const projectB = await seedProject({ domainId: domain.id, name: 'Gulberg', slug: 'gulberg' })

    await seedKnowledgeItem({ domainId: domain.id, content: 'Apartments general' })
    await seedKnowledgeItem({
      domainId: domain.id,
      projectId: projectA.id,
      content: 'Apartments Al Sana',
    })
    await seedKnowledgeItem({
      domainId: domain.id,
      projectId: projectB.id,
      content: 'Apartments Gulberg',
    })

    await client.realEstateProject.update({
      where: { id: projectA.id },
      data: { status: 'ARCHIVED' },
    })

    const result = await retrieveKnowledge({
      domainId: domain.id,
      question: 'apartments',
      projectId: projectA.id,
    })

    expect(result.candidates.map((c) => c.content)).toEqual(['Apartments general'])
  })

  it('matches English, Urdu and Roman Urdu project knowledge', async () => {
    const domain = await seedDomain()
    const project = await seedProject({
      domainId: domain.id,
      name: 'Al Sana Heights',
      slug: 'al-sana-heights',
      aliases: ['السنہ ہائٹس', 'al sana'],
    })
    await seedKnowledgeItem({
      domainId: domain.id,
      projectId: project.id,
      title: 'قیمت',
      content: 'قیمت کی مکمل تفصیل',
    })
    await seedKnowledgeItem({
      domainId: domain.id,
      projectId: project.id,
      title: 'Qeemat',
      content: 'Qeemat ki tafseel',
    })

    const urdu = await retrieveKnowledge({
      domainId: domain.id,
      question: 'قیمت کیا',
      projectId: project.id,
    })
    expect(urdu.candidates.map((c) => c.title)).toContain('قیمت')

    const roman = await retrieveKnowledge({
      domainId: domain.id,
      question: 'qeemat kitni hai',
      projectId: project.id,
    })
    expect(roman.candidates.map((c) => c.title)).toContain('Qeemat')
  })
})

describe('questionnaire project association (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(async () => {
    await cleanup()
    await client.$disconnect()
  })

  async function flowRoom() {
    const domain = await seedDomain()
    const customer = await seedCustomer({ domainId: domain.id, name: 'Visitor' })
    const steps = [
      {
        key: 'project',
        position: 1,
        type: 'CHOICE' as const,
        prompt: 'Which project are you interested in?',
        qualificationField: 'PROJECT' as const,
      },
      {
        key: 'property-type',
        position: 2,
        type: 'TEXT' as const,
        prompt: 'What type of property?',
        qualificationField: 'PROPERTY_TYPE' as const,
      },
      {
        key: 'budget',
        position: 3,
        type: 'TEXT' as const,
        prompt: 'What is your budget?',
        qualificationField: 'BUDGET' as const,
      },
    ]
    for (const step of steps) {
      await seedFlowStep({ domainId: domain.id, ...step })
    }
    const token = `tok-${uid()}`
    const room = await seedRoom({
      id: uid(),
      domainId: domain.id,
      customerId: customer.id,
      status: 'BOT',
      currentStepKey: 'project',
      sessionTokenHash: hashToken(token),
      consentAt: new Date(),
      lastActivityAt: new Date(),
    })
    return { domain, customer, room, token }
  }

  it('associates the room, projects qualification fields and preserves the original answers', async () => {
    const { domain, room, token } = await flowRoom()
    const project = await seedProject({
      domainId: domain.id,
      name: 'Al Sana Heights',
      slug: 'al-sana-heights',
      aliases: ['السنہ ہائٹس'],
    })

    const first = await answer(token, 'project', 'السنہ ہائٹس')
    expect(first.status).toBe(200)
    expect((await client.chatRoom.findUnique({ where: { id: room.id } }))?.projectId).toBe(
      project.id
    )

    const second = await answer(token, 'property-type', 'Apartment')
    expect(second.status).toBe(200)
    const third = await answer(token, 'budget', '50 lakh')
    expect(third.status).toBe(200)

    const qualification = await client.leadQualification.findUnique({ where: { roomId: room.id } })
    expect(qualification).toMatchObject({
      propertyType: 'Apartment',
      budget: '50 lakh',
      status: 'QUALIFIED',
    })

    const responses = await client.customerResponses.findMany({
      where: { roomId: room.id },
    })
    const byStep = Object.fromEntries(responses.map((r) => [r.stepKey, r.answered]))
    expect(byStep).toEqual({
      project: 'السنہ ہائٹس',
      'property-type': 'Apartment',
      budget: '50 lakh',
    })
  })

  it('rejects an archived project, a cross-tenant project and an unknown project without saving an answer', async () => {
    const { domain, room, token } = await flowRoom()
    const otherTenant = await seedDomain()
    await seedProject({
      domainId: domain.id,
      name: 'Archived Project',
      slug: 'archived-project',
      status: 'ARCHIVED',
    })
    await seedProject({
      domainId: otherTenant.id,
      name: 'Foreign Project',
      slug: 'foreign-project',
    })

    for (const value of ['Archived Project', 'Foreign Project', 'No Such Project']) {
      const res = await answer(token, 'project', value)
      expect(res.status).toBe(422)
      const body = await res.json()
      expect(body).toMatchObject({ ok: false, error: 'PROJECT_UNAVAILABLE' })
    }

    expect(await client.customerResponses.count({ where: { roomId: room.id } })).toBe(0)
    const fresh = await client.chatRoom.findUnique({ where: { id: room.id } })
    expect(fresh?.currentStepKey).toBe('project')
    expect(fresh?.projectId).toBeNull()
  })

  it('remains idempotent for a replayed project answer', async () => {
    const { domain, room, token } = await flowRoom()
    await seedProject({
      domainId: domain.id,
      name: 'Al Sana Heights',
      slug: 'al-sana-heights',
    })

    const [a, b] = await Promise.all([
      answer(token, 'project', 'Al Sana Heights'),
      answer(token, 'project', 'Al Sana Heights'),
    ])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(await client.customerResponses.count({ where: { roomId: room.id } })).toBe(1)
  })
})

describe('structured lead summary (real PostgreSQL)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(async () => {
    await cleanup()
    await client.$disconnect()
  })

  async function qualifiedRoom() {
    const { domain, user } = await ownerOf()
    setClerk(user.clerkId)
    const customer = await seedCustomer({ domainId: domain.id, name: 'Lead' })
    const project = await seedProject({
      domainId: domain.id,
      name: 'Al Sana Heights',
      slug: 'al-sana-heights',
    })
    const room = await seedRoom({
      id: uid(),
      domainId: domain.id,
      customerId: customer.id,
      status: 'BOT',
      projectId: project.id,
      consentAt: new Date(),
    })
    await client.customerResponses.create({
      data: {
        roomId: room.id,
        customerId: customer.id,
        stepKey: 'budget',
        question: 'What is your budget?',
        answered: '50 lakh',
      },
    })
    await client.leadQualification.create({
      data: {
        roomId: room.id,
        domainId: domain.id,
        budget: '50 lakh',
        status: 'QUALIFIED',
      },
    })
    return { domain, user, customer, project, room }
  }

  it('returns the structured summary for an authorized agent', async () => {
    const { room, project } = await qualifiedRoom()

    const res = await onGetLeadQualification(room.id)
    expect(res.ok).toBe(true)
    const data = (res as any).data
    expect(data.project).toMatchObject({ id: project.id, name: 'Al Sana Heights' })
    expect(data.qualification).toMatchObject({ budget: '50 lakh', status: 'QUALIFIED' })
  })

  it('exposes the project and qualification status in the conversation list', async () => {
    const { domain, room } = await qualifiedRoom()

    const res = await onGetDomainChatRooms(domain.id)
    expect(res.ok).toBe(true)
    const item = (res as any).data.items.find((i: any) => i.id === room.id)
    expect(item.project).toMatchObject({ name: 'Al Sana Heights' })
    expect(item.qualificationStatus).toBe('QUALIFIED')
  })

  it('edits the structured projection without overwriting questionnaire responses', async () => {
    const { room } = await qualifiedRoom()

    const res = await onUpdateLeadQualification(room.id, {
      budget: '75 lakh',
      timeline: '3 months',
      status: 'CONTACTED',
      notes: 'Called once',
    })
    expect(res.ok).toBe(true)

    const qualification = await client.leadQualification.findUnique({ where: { roomId: room.id } })
    expect(qualification).toMatchObject({
      budget: '75 lakh',
      timeline: '3 months',
      status: 'CONTACTED',
      notes: 'Called once',
    })

    // Original answer history is untouched.
    const response = await client.customerResponses.findFirst({ where: { roomId: room.id } })
    expect(response?.answered).toBe('50 lakh')
  })

  it('rejects a user from another tenant', async () => {
    const { room } = await qualifiedRoom()

    const outsider = await seedUser()
    setClerk(outsider.clerkId)

    const read = await onGetLeadQualification(room.id)
    expect(read.ok).toBe(false)
    if (!read.ok) expect(read.error).toBe('FORBIDDEN')

    const write = await onUpdateLeadQualification(room.id, { budget: 'hijack' })
    expect(write.ok).toBe(false)

    const qualification = await client.leadQualification.findUnique({ where: { roomId: room.id } })
    expect(qualification?.budget).toBe('50 lakh')
  })
})
