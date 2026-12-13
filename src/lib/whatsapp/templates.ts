/**
 * WhatsApp message templates: read the variables a template needs and build
 * the Graph API `components` for a send. Pure and shared with the UI.
 *
 * Template JSON is Meta's own (`GET /{waba}/message_templates`):
 *   HEADER { format: TEXT|IMAGE|VIDEO|DOCUMENT|LOCATION, text? }
 *   BODY   { text }            FOOTER { text }
 *   BUTTONS { buttons: [{ type: QUICK_REPLY|URL|PHONE_NUMBER|COPY_CODE|OTP|..., text, url? }] }
 * Variables are positional ({{1}}) or named ({{first_name}}).
 */

export type TemplateButton = { type: string; text?: string; url?: string; otp_type?: string }
export type TemplateComponent = {
  type: string
  format?: string
  text?: string
  buttons?: TemplateButton[]
}

export type TemplateLike = {
  name: string
  language: string
  parameterFormat?: string | null
  components: unknown
}

export type TemplateParams = {
  /** Text for a TEXT header variable, or an https link for a media header. */
  header?: { text?: string; mediaLink?: string; filename?: string }
  /** Body variables by key: '1', '2', ... or the variable name. */
  body?: Record<string, string>
  /** Per button index: the URL suffix, coupon code or one-time code. */
  buttons?: Record<string, string>
}

export type TemplateNeeds = {
  header: { kind: 'none' } | { kind: 'text'; variables: string[] } | { kind: 'media'; format: 'IMAGE' | 'VIDEO' | 'DOCUMENT' } | { kind: 'unsupported'; format: string }
  body: string[]
  /** Buttons that need a value at send time, by index. */
  buttons: Array<{ index: number; type: 'URL' | 'COPY_CODE' | 'OTP' }>
}

const VARIABLE = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g

function variablesIn(text: string | undefined): string[] {
  if (!text) return []
  const seen = new Set<string>()
  for (const match of text.matchAll(VARIABLE)) seen.add(match[1])
  return [...seen]
}

export function templateComponents(template: Pick<TemplateLike, 'components'>): TemplateComponent[] {
  return Array.isArray(template.components) ? (template.components as TemplateComponent[]) : []
}

const find = (components: TemplateComponent[], type: string) =>
  components.find((c) => c.type?.toUpperCase() === type)

/** What a send of this template must supply. */
export function templateNeeds(template: Pick<TemplateLike, 'components'>): TemplateNeeds {
  const components = templateComponents(template)
  const header = find(components, 'HEADER')
  const format = header?.format?.toUpperCase()
  const needs: TemplateNeeds = {
    header: !header
      ? { kind: 'none' }
      : format === 'TEXT' || !format
        ? variablesIn(header.text).length
          ? { kind: 'text', variables: variablesIn(header.text) }
          : { kind: 'none' }
        : format === 'IMAGE' || format === 'VIDEO' || format === 'DOCUMENT'
          ? { kind: 'media', format }
          : { kind: 'unsupported', format },
    body: variablesIn(find(components, 'BODY')?.text),
    buttons: [],
  }
  ;(find(components, 'BUTTONS')?.buttons ?? []).forEach((button, index) => {
    const type = button.type?.toUpperCase()
    if (type === 'URL' && variablesIn(button.url).length) needs.buttons.push({ index, type: 'URL' })
    else if (type === 'COPY_CODE') needs.buttons.push({ index, type: 'COPY_CODE' })
    else if (type === 'OTP' && button.otp_type?.toUpperCase() !== 'ZERO_TAP') needs.buttons.push({ index, type: 'OTP' })
  })
  return needs
}

function fill(text: string, values: Record<string, string>): string {
  return text.replace(VARIABLE, (_, key: string) => values[key] ?? `{{${key}}}`)
}

export type BuiltTemplate =
  | { ok: true; components: Record<string, unknown>[]; text: string }
  | { ok: false; error: string; missing?: string[] }

const MAX_PARAM = 1024

/**
 * Builds the Graph `components` for a send and a plain-text rendering for
 * the conversation history. Every variable must be supplied: Meta rejects a
 * send with a missing parameter, so we refuse it first.
 */
export function buildTemplateSend(template: TemplateLike, params: TemplateParams = {}): BuiltTemplate {
  const needs = templateNeeds(template)
  const named = template.parameterFormat?.toUpperCase() === 'NAMED'
  const components: Record<string, unknown>[] = []
  const missing: string[] = []
  const value = (v: string | undefined) => (typeof v === 'string' ? v.trim() : '')
  const textParam = (key: string, text: string) => ({
    type: 'text',
    text,
    ...(named ? { parameter_name: key } : {}),
  })

  if (needs.header.kind === 'unsupported') return { ok: false, error: 'TEMPLATE_HEADER_UNSUPPORTED' }
  if (needs.header.kind === 'text') {
    const text = value(params.header?.text)
    if (!text) missing.push('header')
    else components.push({ type: 'header', parameters: [textParam(needs.header.variables[0], text.slice(0, 60))] })
  } else if (needs.header.kind === 'media') {
    const link = value(params.header?.mediaLink)
    if (!link) missing.push('header')
    else if (!/^https:\/\//i.test(link)) return { ok: false, error: 'MEDIA_LINK_NOT_HTTPS' }
    else {
      const kind = needs.header.format.toLowerCase()
      const filename = value(params.header?.filename)
      components.push({
        type: 'header',
        parameters: [{ type: kind, [kind]: { link, ...(kind === 'document' && filename ? { filename } : {}) } }],
      })
    }
  }

  const bodyValues: Record<string, string> = {}
  for (const key of needs.body) {
    const v = value(params.body?.[key])
    if (!v) missing.push(`body.${key}`)
    else bodyValues[key] = v.slice(0, MAX_PARAM)
  }
  if (needs.body.length && !missing.some((m) => m.startsWith('body.'))) {
    // Positional parameters must be sent in numeric order.
    const ordered = named ? needs.body : [...needs.body].sort((a, b) => Number(a) - Number(b))
    components.push({ type: 'body', parameters: ordered.map((key) => textParam(key, bodyValues[key])) })
  }

  for (const button of needs.buttons) {
    const v = value(params.buttons?.[String(button.index)])
    if (!v) {
      missing.push(`buttons.${button.index}`)
      continue
    }
    components.push(
      button.type === 'COPY_CODE'
        ? {
            type: 'button',
            sub_type: 'copy_code',
            index: String(button.index),
            parameters: [{ type: 'coupon_code', coupon_code: v.slice(0, 15) }],
          }
        : {
            type: 'button',
            sub_type: 'url',
            index: String(button.index),
            parameters: [{ type: 'text', text: v.slice(0, 2000) }],
          }
    )
  }

  if (missing.length) return { ok: false, error: 'TEMPLATE_PARAMS_MISSING', missing }

  const parts = templateComponents(template)
  const header = find(parts, 'HEADER')
  const headerText =
    needs.header.kind === 'media'
      ? `[${needs.header.format[0]}${needs.header.format.slice(1).toLowerCase()}]`
      : header?.text
        ? fill(header.text, needs.header.kind === 'text' ? { [needs.header.variables[0]]: value(params.header?.text) } : {})
        : ''
  const body = fill(find(parts, 'BODY')?.text ?? '', bodyValues)
  const footer = find(parts, 'FOOTER')?.text ?? ''
  const buttons = (find(parts, 'BUTTONS')?.buttons ?? []).map((b) => b.text).filter(Boolean)
  const text = [headerText, body, footer, buttons.length ? buttons.map((b) => `[${b}]`).join(' ') : '']
    .filter(Boolean)
    .join('\n')
    .slice(0, 4000)
  return { ok: true, components, text }
}
