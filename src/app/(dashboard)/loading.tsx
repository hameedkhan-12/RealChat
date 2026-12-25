import { PageContainer } from '@/components/shell/page'

/**
 * Shown the moment a sidebar link is clicked, while the server renders the
 * page. Without it the old page stays on screen until the new one is ready,
 * which reads as "nothing happened". Pages with their own layout (inbox,
 * reports) keep their own loading screens.
 */
export default function Loading() {
  return (
    <PageContainer>
      <div role="status" aria-label="Loading" className="space-y-6">
        <div className="flex items-end justify-between gap-4">
          <div className="space-y-2">
            <div className="h-7 w-56 animate-pulse rounded-lg bg-muted" />
            <div className="h-4 w-80 max-w-full animate-pulse rounded bg-muted" />
          </div>
          <div className="h-9 w-28 animate-pulse rounded-lg bg-muted" />
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl bg-muted" />
          ))}
        </div>
        <div className="space-y-2 rounded-xl border p-4">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="h-10 animate-pulse rounded-lg bg-muted" />
          ))}
        </div>
      </div>
    </PageContainer>
  )
}
