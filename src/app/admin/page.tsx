import { notFound } from 'next/navigation'
import { onAdminListWorkspaces } from '@/actions/billing'
import { isPlatformAdmin } from '@/server/billing/admin'
import { AdminClient } from './admin-client'
import { getSystemStatus } from '@/server/system-status'
import { SystemStatusPanel } from './system-status'

export const metadata = { title: 'Admin · RealChat' }
export const dynamic = 'force-dynamic'

/** Platform admins only (PLATFORM_ADMIN_EMAILS): every workspace's plan, usage and upgrade requests. */
export default async function AdminPage() {
  if (!(await isPlatformAdmin())) notFound()
  const [res, status] = await Promise.all([onAdminListWorkspaces(), getSystemStatus()])
  return (
    <main className="min-h-dvh bg-muted/40">
      <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 md:px-8">
        <header>
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Platform admin</p>
          <h1 className="text-2xl font-semibold tracking-tight">System and plans</h1>
          <p className="text-sm text-muted-foreground">Is everything running, and which workspaces are on which plan. Customers never see this page.</p>
        </header>
        <SystemStatusPanel status={status} />
        {res.ok ? <AdminClient initial={res.data} /> : <p role="alert" className="text-sm text-destructive">Could not load workspaces.</p>}
      </div>
    </main>
  )
}
