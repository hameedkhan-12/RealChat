import { redirect } from 'next/navigation'
import { onGetAllAccountDomains } from '@/actions/settings'
import { NoWebsite, PageContainer } from '@/components/shell/page'
import { settingsSlug } from '@/constants/navigation'
import { pickWebsite } from '@/lib/current-website'

/** Settings belong to a website: open the current one's. */
export default async function SettingsIndex() {
  const website = await pickWebsite((await onGetAllAccountDomains())?.domains ?? [])
  if (website) redirect(`/settings/${settingsSlug(website.name)}`)
  return <PageContainer><NoWebsite /></PageContainer>
}
