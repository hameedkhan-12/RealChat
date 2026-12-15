import { describe, it, expect, afterEach, vi } from 'vitest'
import { currentUser } from '@clerk/nextjs/server'
import { client } from '@/lib/prisma'
import { onGetCurrentDomainInfo, onGetEmbedConfig } from '@/actions/settings'
import { uid, seedDomain, seedUser, seedDomainMember, cleanup } from './seed'

async function as(domainId: string, role: 'OWNER' | 'AGENT') {
  const user = await seedUser({ email: `${uid()}@example.com` })
  await seedDomainMember({ domainId, userId: user.id, role })
  vi.mocked(currentUser).mockResolvedValue({ id: user.clerkId } as never)
}

describe('website settings data (real PostgreSQL)', () => {
  afterEach(async () => {
    await cleanup()
  })

  it("returns the viewer's own role, so owners get editable settings", async () => {
    const name = `skyline-${uid().slice(0, 8)}`
    const domain = await seedDomain({ name: `${name}.pk` })
    await as(domain.id, 'OWNER')
    expect((await onGetCurrentDomainInfo(name))?.domains[0]).toMatchObject({ id: domain.id, role: 'OWNER' })
    await as(domain.id, 'AGENT')
    expect((await onGetCurrentDomainInfo(name))?.domains[0]).toMatchObject({ role: 'AGENT' })
  })

  it("includes the website's time zone in the install-widget config, so saving keeps it", async () => {
    const domain = await seedDomain()
    await client.domain.update({ where: { id: domain.id }, data: { timezone: 'Asia/Karachi' } })
    await as(domain.id, 'OWNER')
    const res = await onGetEmbedConfig(domain.id)
    expect(res.ok && (res.data as { timezone: string }).timezone).toBe('Asia/Karachi')
  })
})
