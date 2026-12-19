'use client'

import { Printer } from 'lucide-react'
import { Button } from '@/components/ui/button'

/** Print or "Save as PDF" from the browser's print dialog. */
export function PrintButton() {
  return (
    <Button variant="outline" className="gap-2" onClick={() => window.print()}>
      <Printer className="size-4" aria-hidden /> Print or PDF
    </Button>
  )
}
