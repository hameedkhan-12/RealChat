/**
 * Minimal responsive email shell. Every interpolated value is escaped here, so
 * templates can pass raw customer data without building HTML themselves.
 */

export function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[c]!,
  )
}

function safeHttpUrl(value: string): string | null {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

export type EmailRow = { label: string; value?: string | null }

export type EmailLayoutInput = {
  companyName: string
  heading: string
  intro?: string | null
  rows?: EmailRow[]
  /** Titled groups of rows after the main rows (e.g. a daily summary). */
  sections?: { title: string; rows: EmailRow[]; empty?: string }[]
  cta?: { label: string; url: string } | null
  footer?: string | null
}

export function renderEmailLayout(input: EmailLayoutInput): { text: string; html: string } {
  const rows = (input.rows ?? []).filter((row) => row.value != null && String(row.value).trim() !== '')
  const ctaUrl = input.cta ? safeHttpUrl(input.cta.url) : null
  const sections = (input.sections ?? []).map((section) => ({
    ...section,
    rows: section.rows.filter((row) => row.value != null && String(row.value).trim() !== ''),
  }))

  const text = [
    input.heading,
    '',
    ...(input.intro ? [input.intro, ''] : []),
    ...rows.map((row) => `${row.label}: ${row.value}`),
    ...sections.flatMap((section) => [
      '',
      section.title.toUpperCase(),
      ...(section.rows.length ? section.rows.map((row) => `- ${row.label}: ${row.value}`) : [section.empty ?? 'None']),
    ]),
    ...(ctaUrl && input.cta ? ['', `${input.cta.label}: ${ctaUrl}`] : []),
    '',
    input.footer ?? `Sent by ${input.companyName} via RealChat.`,
  ].join('\n')

  const rowsHtml = rows
    .map(
      (row) => `
        <tr>
          <td style="padding:6px 0;color:#64748b;font-size:14px;vertical-align:top;width:38%">${escapeHtml(row.label)}</td>
          <td style="padding:6px 0;color:#0f172a;font-size:14px;font-weight:600;vertical-align:top">${escapeHtml(String(row.value))}</td>
        </tr>`,
    )
    .join('')

  const rowHtml = (row: EmailRow) => `
        <tr>
          <td style="padding:6px 0;color:#0f172a;font-size:14px;font-weight:600;vertical-align:top;width:38%">${escapeHtml(row.label)}</td>
          <td style="padding:6px 0;color:#334155;font-size:14px;vertical-align:top">${escapeHtml(String(row.value))}</td>
        </tr>`
  const sectionsHtml = sections
    .map(
      (section) => `
                <h2 style="margin:24px 0 8px;font-size:15px;color:#0f172a">${escapeHtml(section.title)}</h2>
                ${
                  section.rows.length
                    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${section.rows.map(rowHtml).join('')}</table>`
                    : `<p style="margin:0;font-size:14px;color:#64748b">${escapeHtml(section.empty ?? 'None')}</p>`
                }`,
    )
    .join('')

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${escapeHtml(input.heading)}</title>
  </head>
  <body style="margin:0;padding:0;background:#f1f5f9;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;overflow:hidden">
            <tr>
              <td style="padding:20px 24px;border-bottom:1px solid #e2e8f0">
                <span style="font-size:16px;font-weight:700;color:#0f172a">${escapeHtml(input.companyName)}</span>
              </td>
            </tr>
            <tr>
              <td style="padding:24px">
                <h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;color:#0f172a">${escapeHtml(input.heading)}</h1>
                ${input.intro ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155">${escapeHtml(input.intro)}</p>` : ''}
                ${rowsHtml ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rowsHtml}</table>` : ''}
                ${sectionsHtml}
                ${
                  ctaUrl && input.cta
                    ? `<p style="margin:24px 0 0">
                         <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;background:#0f172a;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:10px 18px;border-radius:8px">${escapeHtml(input.cta.label)}</a>
                       </p>`
                    : ''
                }
              </td>
            </tr>
            <tr>
              <td style="padding:16px 24px;background:#f8fafc;border-top:1px solid #e2e8f0;color:#64748b;font-size:12px;line-height:1.5">
                ${escapeHtml(input.footer ?? `Sent by ${input.companyName} via RealChat.`)}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`

  return { text, html }
}

/** Formats an instant in the company timezone, never the server timezone. */
export function formatInTimezone(date: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date)
  } catch {
    return date.toISOString()
  }
}
