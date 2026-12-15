import { cookies } from 'next/headers'
import { onLoginUser } from '@/actions/auth'
import { AppShell } from '@/components/shell/app-shell'
import { ChatProvider } from '@/context/user-chat-context'
import { pickWebsite } from '@/lib/current-website'
import { SIDEBAR_COOKIE } from '@/lib/website-cookie'

const OwnerLayout = async ({ children }: { children: React.ReactNode }) => {
  const authenticated = await onLoginUser()
  if (!authenticated) return null

  const websites = (authenticated.domain ?? []).map((d) => ({ id: d.id, name: d.name, icon: d.icon ?? null }))
  const [current, jar] = await Promise.all([pickWebsite(websites), cookies()])

  return (
    <ChatProvider>
      <AppShell websites={websites} current={current} initialCollapsed={jar.get(SIDEBAR_COOKIE)?.value === 'collapsed'}>
        {children}
      </AppShell>
    </ChatProvider>
  )
}

export default OwnerLayout
