import { MessagesSquare } from 'lucide-react'

/** Right-hand side before a conversation is picked (wide screens only; phones show the list). */
export default function ConversationsPage() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <MessagesSquare className="size-6" aria-hidden />
      </span>
      <div>
        <p className="text-sm font-medium">Pick a conversation</p>
        <p className="mt-1 max-w-xs text-sm text-muted-foreground">
          Choose one from the list. Press <kbd className="rounded border bg-muted px-1 font-mono text-xs">j</kbd> and{' '}
          <kbd className="rounded border bg-muted px-1 font-mono text-xs">k</kbd> to move between conversations.
        </p>
      </div>
    </div>
  )
}
