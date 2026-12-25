import { onGetAllAccountDomains } from '@/actions/settings'
import { onListDuplicateGroups } from '@/actions/leads/duplicates'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { DuplicateGroups } from '@/components/dashboard/leads/duplicates'
import { pickWebsite } from '@/lib/current-website'

/** OWNER: buyers who are in the leads more than once, to merge. */
export default async function DuplicatesPage() {
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [])
  if (!website) return <PageContainer><NoWebsite /></PageContainer>
  const res = await onListDuplicateGroups(website.id)

  return (
    <PageContainer>
      <div className="mb-4">
        <h2 className="text-lg font-semibold">Duplicate buyers</h2>
        <p className="text-sm text-muted-foreground">
          Leads with the same phone or email, or from the same buyer on different channels. Merge them so one agent
          follows up and your reports count the buyer once.
        </p>
      </div>
      {res.ok ? (
        <DuplicateGroups key={website.id} initial={res.data} />
      ) : (
        <p className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">Only the website owner can review duplicates.</p>
      )}
    </PageContainer>
  )
}
