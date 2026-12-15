import { notFound } from 'next/navigation'
import { onAdminListWorkspaces } from '@/actions/billing'
import { isPlatformAdmin } from '@/server/billing/admin'
import { AdminClient } from './admin-client'

export const metadata = { title: 'Admin · RealChat' }
export const dynamic = 'force-dynamic'

/** Platform admins only (PLATFORM_ADMIN_EMAILS): every workspace's plan, usage and upgrade requests. */
export default async function AdminPage() {
  if (!(await isPlatformAdmin())) notFound()
  const res = await onAdminListWorkspaces()
  return (
    <main className="min-h-dvh bg-muted/40">
      <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 md:px-8">
        <header>
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Platform admin</p>
          <h1 className="text-2xl font-semibold tracking-tight">Workspaces and plans</h1>
          <p className="text-sm text-muted-foreground">Switch a workspace&apos;s plan once its payment has arrived. Customers never see this page.</p>
        </header>
        {res.ok ? <AdminClient initial={res.data} /> : <p role="alert" className="text-sm text-destructive">Could not load workspaces.</p>}
      </div>
    </main>
  )
}
