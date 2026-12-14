'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'

type Report = {
  total: number
  created: number
  updated: number
  errors: { row: number; message: string }[]
  committed: boolean
}
type Result = { ok: true; data: unknown } | { ok: false; error: string }

type Props = {
  /** e.g. "projects" or "FAQs", used in labels. */
  noun: string
  /** Header and example rows for the downloadable template. */
  template: string
  templateName: string
  run: (csv: string, commit: boolean) => Promise<Result>
  onImported: () => void
}

/**
 * Pick a CSV, see what it would create and update (and any row errors), then
 * import it in one go. Nothing changes until "Import" is pressed.
 */
export function CsvImport({ noun, template, templateName, run, onImported }: Props) {
  const [csv, setCsv] = useState<string | null>(null)
  const [fileName, setFileName] = useState('')
  const [report, setReport] = useState<Report | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const call = async (text: string, commit: boolean) => {
    setBusy(true)
    setError(null)
    const res = await run(text, commit)
    setBusy(false)
    if (!res.ok) {
      setError('Could not read the file.')
      return null
    }
    const r = res.data as Report
    setReport(r)
    return r
  }

  const choose = async (file: File | undefined) => {
    setReport(null)
    setCsv(null)
    if (!file) return
    if (file.size > 1_000_000) {
      setError('The file is over 1 MB.')
      return
    }
    const text = await file.text()
    setFileName(file.name)
    setCsv(text)
    await call(text, false)
  }

  const apply = async () => {
    if (!csv) return
    const r = await call(csv, true)
    if (r?.committed) {
      setCsv(null)
      onImported()
    }
  }

  const templateHref = `data:text/csv;charset=utf-8,${encodeURIComponent('﻿' + template)}`

  return (
    <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <label className="font-medium">
          Import {noun} from CSV
          <input
            type="file"
            accept=".csv,text/csv"
            className="ml-2 text-xs"
            disabled={busy}
            onChange={(e) => {
              void choose(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </label>
        <a className="text-xs underline" href={templateHref} download={templateName}>
          Download template
        </a>
      </div>
      {busy && <p className="text-xs text-muted-foreground">Checking…</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {report && (
        <div role="status" className="flex flex-col gap-1">
          {report.committed ? (
            <p>
              Imported {fileName}: {report.created} created, {report.updated} updated.
            </p>
          ) : report.errors.length ? (
            <>
              <p className="text-destructive">
                {fileName}: fix {report.errors.length} {report.errors.length === 1 ? 'row' : 'rows'} and choose the file again.
                Nothing was imported.
              </p>
              <ul className="list-disc pl-5 text-xs">
                {report.errors.slice(0, 20).map((e, i) => (
                  <li key={i}>{e.row ? `Row ${e.row}: ` : ''}{e.message}</li>
                ))}
              </ul>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <p>
                {fileName}: {report.created} new, {report.updated} to update.
              </p>
              <Button type="button" size="sm" onClick={() => void apply()} disabled={busy || !csv}>
                Import {report.total} {noun}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => { setCsv(null); setReport(null) }} disabled={busy}>
                Cancel
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
