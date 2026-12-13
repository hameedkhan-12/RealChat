import { NextResponse } from 'next/server'
import { client } from '@/lib/prisma'
import { handle, readJson, HttpError } from '@/lib/http'
import { rateLimit, getClientIp } from '@/lib/rate-limit'
import { requireDomainAccess } from '@/lib/auth'
import { z } from 'zod'
import { createAgentMessage, publishMessageCreated } from '@/server/conversation-ownership'
import {
  sendAgentWhatsAppReply,
  type AgentOutbound,
} from '@/server/communications/whatsapp/whatsapp.service'
import {
  interactiveText,
  validateInteractive,
  type InteractivePayload,
  type MessageContent,
} from '@/lib/whatsapp/content'
import { buildTemplateSend } from '@/lib/whatsapp/templates'

const Text = (max: number) => z.string().trim().min(1).max(max)

const Interactive = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('buttons'),
    body: Text(1024),
    header: Text(60).optional(),
    footer: Text(60).optional(),
    buttons: z.array(z.object({ id: Text(256), title: Text(20) })).min(1).max(3),
  }),
  z.object({
    kind: z.literal('list'),
    body: Text(1024),
    header: Text(60).optional(),
    footer: Text(60).optional(),
    buttonLabel: Text(20),
    sections: z
      .array(
        z.object({
          title: Text(24).optional(),
          rows: z.array(z.object({ id: Text(256), title: Text(24), description: Text(72).optional() })).min(1).max(10),
        })
      )
      .min(1)
      .max(10),
  }),
])

const TemplateParams = z
  .object({
    header: z
      .object({ text: Text(60).optional(), mediaLink: z.string().trim().url().max(2048).optional(), filename: Text(240).optional() })
      .optional(),
    body: z.record(z.string().regex(/^[A-Za-z0-9_]{1,60}$/), Text(1024)).optional(),
    buttons: z.record(z.string().regex(/^\d$/), Text(2000)).optional(),
  })
  .optional()

const WhatsAppContent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('template'), templateId: z.string().uuid(), params: TemplateParams }),
  z.object({ type: z.literal('interactive'), interactive: Interactive }),
  z.object({
    type: z.literal('media'),
    kind: z.enum(['image', 'video', 'audio', 'document']),
    link: z.string().trim().url().max(2048).refine((u) => u.startsWith('https://'), 'https only'),
    caption: Text(1024).optional(),
    filename: Text(240).optional(),
  }),
])

const AgentMessageBody = z
  .object({
    domainId: z.string().uuid(),
    chatRoomId: z.string().uuid(),
    // Plain text. Optional only when `whatsapp` carries the content.
    content: z.string().trim().min(1).max(2000).optional(),
    // Optional client-generated key so a retried send does not duplicate the
    // message. The unique (chatRoomId, idempotencyKey) constraint is the backstop.
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
    whatsapp: WhatsAppContent.optional(),
    // Id of a message in this room to quote (WhatsApp rooms).
    replyToMessageId: z.string().uuid().optional(),
  })
  .refine((b) => b.content || b.whatsapp, { message: 'content or whatsapp is required' })

type Rich = { text: string; content: MessageContent; outbound: AgentOutbound; templateBusinessAccountId?: string }

async function toRich(domainId: string, input: z.infer<typeof WhatsAppContent>, caption?: string): Promise<Rich> {
  if (input.type === 'template') {
    const template = await client.whatsAppTemplate.findFirst({
      where: { id: input.templateId, domainId },
      select: {
        id: true,
        name: true,
        language: true,
        status: true,
        parameterFormat: true,
        components: true,
        businessAccountId: true,
      },
    })
    if (!template) throw new HttpError(404, 'TEMPLATE_NOT_FOUND')
    if (template.status !== 'APPROVED') throw new HttpError(409, 'TEMPLATE_NOT_APPROVED')
    const built = buildTemplateSend(template, input.params ?? {})
    if (!built.ok) throw new HttpError(400, built.error, built.missing ? { missing: built.missing } : undefined)
    return {
      text: built.text,
      content: {
        kind: 'template',
        text: built.text,
        template: { id: template.id, name: template.name, language: template.language },
      },
      outbound: { template: { name: template.name, languageCode: template.language, components: built.components } },
      templateBusinessAccountId: template.businessAccountId,
    }
  }
  if (input.type === 'interactive') {
    const interactive = input.interactive as InteractivePayload
    const error = validateInteractive(interactive)
    if (error) throw new HttpError(400, error)
    const text = interactiveText(interactive)
    return { text, content: { kind: 'interactive', text }, outbound: { interactive } }
  }
  const media = { kind: input.kind, link: input.link, caption: input.caption ?? caption, filename: input.filename }
  const label = `[${input.kind[0].toUpperCase()}${input.kind.slice(1)}]`
  const text = media.caption || (input.filename ? `${label} ${input.filename}` : label)
  return {
    text,
    content: { kind: input.kind, text, media: { link: media.link, filename: media.filename } },
    outbound: { media },
  }
}

export const POST = handle(async (req: Request): Promise<NextResponse> => {
  const ip = getClientIp(req)
  const rl = await rateLimit(`agent:msg:${ip}`, 30, 60)
  if (!rl.success) throw new HttpError(429, 'RATE_LIMITED')

  const input = await readJson(req, AgentMessageBody, 16_384)

  // Membership is checked against the claimed domain; the service then proves
  // the room actually belongs to that same domain.
  const { user } = await requireDomainAccess(input.domainId, 'AGENT')

  const rich = input.whatsapp ? await toRich(input.domainId, input.whatsapp, input.content) : null
  const text = rich?.text ?? input.content!

  // Quoting needs the provider id of a message in this same room.
  let contextMessageId: string | undefined
  if (input.replyToMessageId) {
    const quoted = await client.chatMessage.findFirst({
      where: { id: input.replyToMessageId, chatRoomId: input.chatRoomId, chatRoom: { domainId: input.domainId } },
      select: { providerMessageId: true },
    })
    if (!quoted?.providerMessageId) throw new HttpError(404, 'REPLY_TARGET_NOT_FOUND')
    contextMessageId = quoted.providerMessageId
  }

  // Atomic: row lock + tenant/ownership/status validation + message insert.
  const message = await client.$transaction(async (tx) => {
    return createAgentMessage(tx, {
      roomId: input.chatRoomId,
      domainId: input.domainId,
      clerkUserId: user.id,
      content: text,
      idempotencyKey: input.idempotencyKey,
      richContent: rich
        ? { ...rich.content, ...(contextMessageId ? { contextMessageId } : {}) }
        : contextMessageId
          ? { kind: 'text', text, contextMessageId }
          : undefined,
    })
  }, { maxWait: 10_000, timeout: 15_000 })

  // Only after the transaction has committed. Publishes to the room channel
  // (open transcript) and the domain channel (inbox).
  await publishMessageCreated(input.chatRoomId, message.id, input.domainId)

  if (message.channel === 'WHATSAPP') {
    const sent = await sendAgentWhatsAppReply({
      domainId: input.domainId,
      roomId: input.chatRoomId,
      messageId: message.id,
      content: text,
      outbound: { ...(rich?.outbound ?? { text }), contextMessageId },
      templateBusinessAccountId: rich?.templateBusinessAccountId,
    })
    if (!sent.accepted) {
      return NextResponse.json(
        { ok: true, message, whatsapp: { accepted: false, error: sent.error } },
        { status: 200 }
      )
    }
  }

  return NextResponse.json({ ok: true, message })
})
