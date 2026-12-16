import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { onLoginUser } from '@/actions/auth'
import { AppShell } from '@/components/shell/app-shell'
import { ChatProvider } from '@/context/user-chat-context'
import { pickWebsite } from '@/lib/current-website'
import { SIDEBAR_COOKIE } from '@/lib/website-cookie'
import { getPlanNotice } from '@/server/billing'

const OwnerLayout = async ({ children }: { children: React.ReactNode }) => {
  const authenticated = await onLoginUser()
  if (!authenticated) return null

  const websites = (authenticated.domain ?? []).map((d) => ({ id: d.id, name: d.name, icon: d.icon ?? null }))
  // New accounts (and ones whose user row does not exist yet) set up their
  // workspace and first website before seeing the dashboard.
  if (authenticated.status === 404 || (authenticated.status === 200 && websites.length === 0)) redirect('/onboarding')
  const [current, jar] = await Promise.all([pickWebsite(websites), cookies()])
  const planNotice = current ? await getPlanNotice(current.id).catch(() => null) : null

  return (
    <ChatProvider>
      <AppShell websites={websites} current={current} initialCollapsed={jar.get(SIDEBAR_COOKIE)?.value === 'collapsed'} planNotice={planNotice}>
        {children}
      </AppShell>
    </ChatProvider>
  )
}

export default OwnerLayout
