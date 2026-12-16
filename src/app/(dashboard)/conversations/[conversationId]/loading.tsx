/** Shown the moment a conversation is opened from the inbox. */
export default function Loading() {
  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-background" aria-busy>
      <div className="flex flex-1 flex-col overflow-hidden border-r border-border">
        <div className="flex items-center gap-3 border-b px-4 py-3">
          <span className="size-9 animate-pulse rounded-full bg-muted" />
          <span className="space-y-1.5">
            <span className="block h-3.5 w-40 animate-pulse rounded bg-muted" />
            <span className="block h-3 w-24 animate-pulse rounded bg-muted" />
          </span>
        </div>
        <div className="flex-1 space-y-4 p-4">
          {[48, 64, 36, 56].map((w, i) => (
            <div key={i} className={i % 2 ? 'flex justify-end' : 'flex'}>
              <span className="h-10 animate-pulse rounded-2xl bg-muted" style={{ width: `${w}%` }} />
            </div>
          ))}
        </div>
      </div>
      <div className="hidden w-[340px] flex-col gap-3 border-l border-border p-4 lg:flex">
        <span className="h-4 w-32 animate-pulse rounded bg-muted" />
        <span className="h-24 animate-pulse rounded-lg bg-muted" />
        <span className="h-40 animate-pulse rounded-lg bg-muted" />
      </div>
    </div>
  )
}
