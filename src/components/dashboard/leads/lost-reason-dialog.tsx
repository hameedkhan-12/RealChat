'use client'

import { useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

/** Reasons buyers drop out in Pakistani real estate sales; one click, or type your own. */
export const LOST_REASONS = ['Budget too low', 'Bought elsewhere', 'Location not suitable', 'Not responding', 'Just browsing', 'Plans postponed'] as const

/** Ask why a lead was lost before moving it. `onConfirm` gets the reason, or null to skip. */
export function LostReasonDialog({ name, open, onConfirm, onCancel }: { name: string; open: boolean; onConfirm: (reason: string | null) => void; onCancel: () => void }) {
  const [reason, setReason] = useState('')
  const close = () => {
    setReason('')
    onCancel()
  }
  const submit = () => {
    const r = reason.trim()
    setReason('')
    onConfirm(r || null)
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Why was {name} lost?</DialogTitle>
          <DialogDescription>The reason shows on the lead and in the sales report, so you can see where buyers drop out.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <div className="flex flex-wrap gap-1.5">
            {LOST_REASONS.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setReason(r)}
                className={cn('rounded-full border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-muted', reason === r && 'border-primary bg-primary/10 text-primary')}
              >
                {r}
              </button>
            ))}
          </div>
          <input
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Or write the reason"
            maxLength={500}
            aria-label="Reason"
            className="h-9 w-full rounded-lg border bg-card px-3 text-sm shadow-xs outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
          />
          <DialogFooter>
            <button type="button" onClick={close} className="inline-flex h-9 items-center rounded-lg border bg-card px-3 text-sm font-medium hover:bg-muted">
              Cancel
            </button>
            <button type="submit" className="inline-flex h-9 items-center rounded-lg bg-destructive px-3 text-sm font-medium text-white hover:bg-destructive/90">
              Mark as lost
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
