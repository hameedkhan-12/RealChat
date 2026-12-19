import { Reply, SmilePlus } from 'lucide-react'
import { BotIcon } from '@/icons/bot-icon'
import type { MessageContent } from '@/lib/whatsapp/content'
import { MessageContentView } from './message-content'
import { clockTime, dayKey, dayLabel } from '@/lib/chat-time'

export type TranscriptMessage = {
  id: string
  senderType: 'VISITOR' | 'BOT' | 'AGENT'
  message: string
  createdAt: Date
  seen: boolean
  senderUserId: string | null
  deliveryStatus?: 'QUEUED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | null
  deliveryError?: string | null
  providerMessageId?: string | null
  kind?: string | null
  content?: MessageContent | null
  reactions?: Record<string, string>
}

type Message = TranscriptMessage

type Props = {
  messages: Message[]
  assignedAgentId: string | null
  roomId?: string
  /** WhatsApp rooms: react to and quote messages. */
  onReact?: (message: Message, emoji: string) => void
  onReply?: (message: Message) => void
  /** The website's timezone, for times and day headings. */
  timeZone?: string
}

const QUICK_REACTIONS = ['👍', '❤️', '😂', '🙏']

/** Buyer on the left in a neutral bubble; our side on the right: agents in the brand colour, the AI in a tint of it. */
const BUBBLE: Record<string, string> = {
  VISITOR: 'rounded-bl-md border bg-card text-foreground',
  BOT: 'rounded-br-md bg-primary/10 text-foreground dark:bg-primary/20',
  AGENT: 'rounded-br-md bg-primary text-primary-foreground',
}

/** Provider acceptance is not delivery; show exactly what is known. */
const DELIVERY_LABELS: Record<string, string> = {
  QUEUED: 'Pending',
  SENT: 'Sent',
  DELIVERED: 'Delivered',
  READ: 'Read',
  FAILED: 'Failed',
}

export function ConversationTranscript({ messages, roomId = '', onReact, onReply, timeZone = 'UTC' }: Props) {
  const byProviderId = new Map(
    messages.filter((m) => m.providerMessageId).map((m) => [m.providerMessageId as string, m.message])
  )

  if (messages.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm p-8">
        No messages yet
      </div>
    )
  }

  const now = new Date()
  return (
    <div className="flex flex-col gap-1">
      {messages.map((m, i) => {
        const isAgent = m.senderType === 'AGENT'
        const isBot = m.senderType === 'BOT'
        const ours = isAgent || isBot
        const prev = messages[i - 1]
        const newDay = !prev || dayKey(prev.createdAt, timeZone) !== dayKey(m.createdAt, timeZone)
        // Consecutive messages from the same side within 5 minutes sit together.
        const grouped = !newDay && prev?.senderType === m.senderType && new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < 5 * 60_000

        return (
          <div key={m.id} className="contents">
            {newDay && (
              <div className="my-3 flex items-center gap-3" role="separator">
                <span className="h-px flex-1 bg-border" />
                <span className="text-[11px] font-medium text-muted-foreground" suppressHydrationWarning>{dayLabel(m.createdAt, now, timeZone)}</span>
                <span className="h-px flex-1 bg-border" />
              </div>
            )}
            <div className={`group flex max-w-[78%] flex-col ${ours ? 'items-end self-end' : 'items-start self-start'} ${grouped ? '' : 'mt-2'}`}>
              {!grouped && ours && (
                <span className="mb-1 flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                  {isBot ? (
                    <>
                      <span className="flex size-4 items-center justify-center [&_svg]:size-3.5"><BotIcon /></span> AI assistant
                    </>
                  ) : (
                    'Agent'
                  )}
                </span>
              )}
              <div className={`rounded-2xl px-3.5 py-2 text-sm leading-relaxed break-words ${BUBBLE[m.senderType]}`}>
                <MessageContentView
                  roomId={roomId}
                  text={m.message}
                  content={m.content ?? null}
                  quotedText={m.content?.contextMessageId ? byProviderId.get(m.content.contextMessageId) : null}
                />
              </div>
              {m.reactions && Object.keys(m.reactions).length > 0 && (
                <div className={`-mt-1.5 flex gap-1 ${ours ? 'justify-start' : 'justify-end'}`}>
                  {Object.entries(m.reactions).map(([side, emoji]) => (
                    <span
                      key={side}
                      title={side === 'customer' ? 'Customer reaction' : 'Agent reaction'}
                      className="rounded-full border bg-background px-1.5 text-xs shadow-sm"
                    >
                      {emoji}
                    </span>
                  ))}
                </div>
              )}
              <span className="mt-0.5 flex items-center gap-2 px-1 text-[10px] text-muted-foreground">
                <span suppressHydrationWarning>{clockTime(m.createdAt, timeZone)}</span>
                {m.deliveryStatus && (
                  <span className={m.deliveryStatus === 'FAILED' ? 'font-medium text-destructive' : ''} title={m.deliveryError ?? undefined}>
                    {DELIVERY_LABELS[m.deliveryStatus] ?? m.deliveryStatus}
                  </span>
                )}
                {(onReact || onReply) && m.providerMessageId && (
                  <span className="hidden items-center gap-1 group-focus-within:flex group-hover:flex">
                    {onReact &&
                      QUICK_REACTIONS.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          aria-label={`React ${emoji}`}
                          onClick={() => onReact(m, m.reactions?.agent === emoji ? '' : emoji)}
                          className={`rounded px-1 text-xs hover:bg-muted ${m.reactions?.agent === emoji ? 'bg-muted' : ''}`}
                        >
                          {emoji}
                        </button>
                      ))}
                    {onReact && <SmilePlus className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />}
                    {onReply && (
                      <button
                        type="button"
                        aria-label="Reply to this message"
                        onClick={() => onReply(m)}
                        className="flex items-center gap-1 rounded px-1 text-xs hover:bg-muted"
                      >
                        <Reply className="h-3 w-3" aria-hidden /> Reply
                      </button>
                    )}
                  </span>
                )}
              </span>
            </div>
          </div>
        )
      })}
    </div>
  )
}
