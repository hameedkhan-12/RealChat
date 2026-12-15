import { describe, it, expect } from 'vitest'
import { NAV_GROUPS, isActive, pageMeta, settingsSlug } from '@/constants/navigation'

describe('navigation', () => {
  it('lists every page once', () => {
    const hrefs = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href))
    expect(new Set(hrefs).size).toBe(hrefs.length)
    expect(hrefs).toEqual(expect.arrayContaining(['/dashboard', '/conversations', '/leads', '/settings', '/embed', '/analytics']))
  })

  it('names the page, its group and its purpose', () => {
    expect(pageMeta('/leads')).toMatchObject({ group: 'Sales', title: 'Leads' })
    expect(pageMeta('/settings/skyline')).toMatchObject({ group: 'Setup', title: 'Website settings' })
  })

  it('gives detail pages a link back to their list', () => {
    expect(pageMeta('/conversations/123')).toMatchObject({ title: 'Conversation', group: 'Overview', parent: { label: 'Inbox', href: '/conversations' } })
    expect(pageMeta('/leads/abc').parent).toEqual({ label: 'Leads', href: '/leads' })
  })

  it('marks list items active on their detail pages only', () => {
    expect(isActive('/leads/abc', '/leads')).toBe(true)
    expect(isActive('/leads-archive', '/leads')).toBe(false)
  })

  it('builds the settings slug from the website name', () => {
    expect(settingsSlug('skylinerealty.pk')).toBe('skylinerealty')
  })
})
