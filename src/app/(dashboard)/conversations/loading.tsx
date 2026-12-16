import { PageContainer } from '@/components/shell/page'

/** Shown the moment the inbox is opened, while the first page is read. */
export default function Loading() {
  return (
    <PageContainer>
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between" aria-hidden>
        <div className="h-10 w-80 animate-pulse rounded-lg bg-muted" />
        <div className="h-9 w-full animate-pulse rounded-lg bg-muted md:w-80" />
      </div>
      <div className="overflow-hidden rounded-xl border bg-card shadow-xs" aria-busy>
        <ul className="divide-y">
          {Array.from({ length: 6 }, (_, i) => (
            <li key={i} className="flex items-start gap-3 px-4 py-3.5">
              <span className="size-10 shrink-0 animate-pulse rounded-full bg-muted" />
              <span className="flex-1 space-y-2 py-0.5">
                <span className="block h-3.5 w-1/3 animate-pulse rounded bg-muted" />
                <span className="block h-3 w-2/3 animate-pulse rounded bg-muted" />
              </span>
            </li>
          ))}
        </ul>
      </div>
    </PageContainer>
  )
}
