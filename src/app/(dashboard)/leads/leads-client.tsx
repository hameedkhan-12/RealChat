'use client'

import { onDeleteLead, onExportLeadsCSV, onGetLeads } from '@/actions/settings'
import Link from 'next/link'
import React, { useEffect, useState } from 'react'

type LeadsClientProps = {
  domainId: string
  initialLeads: any[]
}

export function LeadsClient({
  domainId,
  initialLeads,
}: LeadsClientProps) {
  const [leads, setLeads] = useState<any[]>(initialLeads)
  const [loadedDomainId, setLoadedDomainId] = useState(domainId)
  const [deleting, setDeleting] = useState<string | null>(null)
  const loading = loadedDomainId !== domainId

  useEffect(() => {
    if (!domainId) return
    let cancelled = false
    onGetLeads(domainId)
      .then((res) => {
        if (!cancelled && res?.ok) setLeads((res.data as any).leads || [])
      })
      .finally(() => {
        if (!cancelled) setLoadedDomainId(domainId)
      })
    return () => {
      cancelled = true
    }
  }, [domainId])

  const onDelete = async (id: string) => {
    setDeleting(id)
    const res = await onDeleteLead(domainId, id)
    if (res?.ok) {
      setLeads((prev) => prev.filter((l) => l.id !== id))
    }
    setDeleting(null)
  }

  const onExport = async () => {
    const res = await onExportLeadsCSV(domainId)
    if (res?.ok) {
      const csv = (res.data as any).csv
      const blob = new Blob([csv], { type: 'text/csv' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = (res.data as any).filename || 'leads.csv'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          <span className="font-semibold text-foreground">{leads.length.toLocaleString('en-US')}</span> lead{leads.length === 1 ? '' : 's'}
        </p>
        <div className="flex gap-2">
          <button
            onClick={onExport}
            className="inline-flex h-9 items-center gap-2 rounded-lg border bg-card px-3 text-sm font-medium shadow-xs transition-colors hover:bg-accent disabled:opacity-50"
            disabled={loading || leads.length === 0}
          >
            Export CSV
          </button>
        </div>
      </div>
      <div className="overflow-x-auto rounded-xl border bg-card shadow-xs">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b bg-muted/40 text-xs uppercase tracking-wide">
              <th className="whitespace-nowrap px-4 py-3 font-medium text-muted-foreground">Name</th>
              <th className="whitespace-nowrap px-4 py-3 font-medium text-muted-foreground">Email</th>
              <th className="whitespace-nowrap px-4 py-3 font-medium text-muted-foreground">Phone</th>
              <th className="whitespace-nowrap px-4 py-3 font-medium text-muted-foreground">Project</th>
              <th className="whitespace-nowrap px-4 py-3 font-medium text-muted-foreground">Qualification</th>
              <th className="whitespace-nowrap px-4 py-3 font-medium text-muted-foreground">Stage</th>
              <th className="whitespace-nowrap px-4 py-3 font-medium text-muted-foreground">Agent</th>
              <th className="whitespace-nowrap px-4 py-3 font-medium text-muted-foreground">Next follow-up</th>
              <th className="whitespace-nowrap px-4 py-3 font-medium text-muted-foreground">Consent</th>
              <th className="whitespace-nowrap px-4 py-3 font-medium text-muted-foreground">Created</th>
              <th className="whitespace-nowrap px-4 py-3 font-medium text-muted-foreground text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {leads.length === 0 ? (
              <tr>
                <td colSpan={11} className="p-3 text-muted-foreground text-center">
                  No leads yet
                </td>
              </tr>
            ) : (
              leads.map((l: any) => {
                const latestRoom = l.chatRooms?.[0]
                const lead = latestRoom?.lead
                const nextFollowUp = lead?.followUps?.[0]
                return (
                <tr key={l.id} className="border-b transition-colors last:border-0 hover:bg-muted/40">
                  <td className="px-4 py-3 text-sm">
                    <Link
                      href={`/leads/${l.id}`}
                      className="whitespace-nowrap font-medium text-foreground hover:text-primary"
                    >
                      {l.name || 'Unnamed lead'}
                    </Link>
                  </td>
                  <td className="px-4 py-3 text-sm">{l.email || '—'}</td>
                  <td className="px-4 py-3 text-sm">{l.phone || '—'}</td>
                  <td className="px-4 py-3 text-sm">{latestRoom?.project?.name || '—'}</td>
                  <td className="px-4 py-3 text-sm">
                    {latestRoom?.qualification?.status ? (
                      <span className="whitespace-nowrap rounded-full bg-muted px-2 py-0.5 text-xs font-medium capitalize text-muted-foreground">
                        {latestRoom.qualification.status}
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-sm">
                    {lead?.status ? (
                      <span className="whitespace-nowrap rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium capitalize text-primary ring-1 ring-inset ring-primary/20">
                        {lead.status.replaceAll('_', ' ').toLowerCase()}
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-sm">{lead?.assignedTo?.fullname || '—'}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground">
                    {nextFollowUp
                      ? `${nextFollowUp.title} (${new Date(nextFollowUp.dueAt).toLocaleDateString()})`
                      : '—'}
                  </td>
                  <td className="px-4 py-3 text-sm">
                    {l.consentAt ? (
                      <span className="text-xs text-emerald-600">Yes</span>
                    ) : (
                      <span className="text-xs text-muted-foreground">No</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground">
                    {new Date(l.createdAt).toLocaleDateString()}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      onClick={() => onDelete(l.id)}
                      disabled={deleting === l.id}
                      className="rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:opacity-50"
                    >
                      {deleting === l.id ? 'Deleting...' : 'Delete'}
                    </button>
                  </td>
                </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
