import { onGetAllAccountDomains } from '@/actions/settings'
import { AppointmentsClient } from '@/components/dashboard/appointments/appointments-client'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { requireDomainAccess } from '@/lib/auth'
import { pickWebsite } from '@/lib/current-website'
import { client } from '@/lib/prisma'
import { listAppointments } from '@/server/bookings/appointments'

export default async function AppointmentsPage({ searchParams }: { searchParams: Promise<{ domain?: string }> }) {
  const sp = await searchParams
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [], sp.domain)
  if (!website) return <PageContainer><NoWebsite /></PageContainer>

  await requireDomainAccess(website.id)
  const [rows, domain] = await Promise.all([
    listAppointments(website.id),
    client.domain.findUnique({ where: { id: website.id }, select: { timezone: true } }),
  ])

  return (
    <PageContainer>
      <AppointmentsClient key={website.id} domainId={website.id} initialRows={rows} timeZone={domain?.timezone || 'UTC'} nowIso={new Date().toISOString()} />
    </PageContainer>
  )
}
