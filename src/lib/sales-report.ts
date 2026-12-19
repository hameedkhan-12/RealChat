/** Formatting shared by the sales report page and the weekly email. */

/** "40 sec", "12 min", "3.5 hours", "2 days". */
export function formatDuration(seconds: number | null): string {
  if (seconds == null) return '–'
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} sec`
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`
  if (seconds < 86_400) {
    const h = Math.round((seconds / 3600) * 10) / 10
    return `${h} ${h === 1 ? 'hour' : 'hours'}`
  }
  const d = Math.round((seconds / 86_400) * 10) / 10
  return `${d} ${d === 1 ? 'day' : 'days'}`
}

/** "+25%", "−10%", "new" when there was nothing before, "" when both are zero. */
export function formatChange(current: number, previous: number): { text: string; tone: 'up' | 'down' | 'flat' } {
  if (previous <= 0) return current > 0 ? { text: 'new', tone: 'up' } : { text: '', tone: 'flat' }
  const pct = Math.round(((current - previous) / previous) * 100)
  if (pct === 0) return { text: 'same', tone: 'flat' }
  return { text: `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%`, tone: pct > 0 ? 'up' : 'down' }
}

/** Share of a total as a whole percentage, safe for zero. */
export function share(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 100) : 0
}

export const CHANNEL_LABELS: Record<string, string> = { WIDGET: 'Website chat', WHATSAPP: 'WhatsApp' }

/** "1 visit", "3 visits". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}
