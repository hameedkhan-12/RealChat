import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Reply, SmilePlus, User } from 'lucide-react'
import { BotIcon } from '@/icons/bot-icon'
import type { MessageContent } from '@/lib/whatsapp/content'
import { MessageContentView } from './message-content'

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
}

const QUICK_REACTIONS = ['👍', '❤️', '😂', '🙏']

const SENDER_LABELS: Record<string, string> = {
  VISITOR: 'Visitor',
  BOT: 'AI Assistant',
  AGENT: 'Agent',
}

const SENDER_VARIANTS: Record<string, string> = {
  VISITOR: 'bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-200',
  BOT: 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-200',
  AGENT: 'bg-green-50 text-green-700 dark:bg-green-950 dark:text-green-200',
}

/** Provider acceptance is not delivery; show exactly what is known. */
const DELIVERY_LABELS: Record<string, string> = {
  QUEUED: 'Pending',
  SENT: 'Sent',
  DELIVERED: 'Delivered',
  READ: 'Read',
  FAILED: 'Failed',
}

export function ConversationTranscript({ messages, assignedAgentId, roomId = '', onReact, onReply }: Props) {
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

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4">
      {messages.map((m) => {
        const isAgent = m.senderType === 'AGENT'
        const isVisitor = m.senderType === 'VISITOR'
        const isBot = m.senderType === 'BOT'

        return (
          <div
            key={m.id}
            className="flex gap-3 max-w-[80%]"
            style={{
              alignSelf: isAgent ? 'flex-end' : 'flex-start',
              flexDirection: isAgent ? 'row-reverse' : 'row',
            }}
          >
            {!isAgent && (
              <div className="flex-shrink-0 h-6 w-6 rounded-full bg-muted flex items-center justify-center text-[10px]">
                {isBot ? (
                  <div className="flex-shrink-0 h-6 w-6 rounded-full bg-muted flex items-center justify-center"><BotIcon /></div>
                ) : (
                  <Avatar className="h-4 w-4">
                    <AvatarFallback className="bg-muted"><User /></AvatarFallback>
                  </Avatar>
                )}
              </div>
            )}
            <div className="group relative flex flex-col">
              <div
                className={`rounded-lg px-3 py-2 text-sm leading-relaxed break-words shadow-sm ${
                  SENDER_VARIANTS[m.senderType]
                }`}
              >
                <MessageContentView
                  roomId={roomId}
                  text={m.message}
                  content={m.content ?? null}
                  quotedText={m.content?.contextMessageId ? byProviderId.get(m.content.contextMessageId) : null}
                />
              </div>
              {m.reactions && Object.keys(m.reactions).length > 0 && (
                <div className={`-mt-2 flex gap-1 ${isAgent ? 'justify-start' : 'justify-end'}`}>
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
              {(onReact || onReply) && m.providerMessageId && (
                <div className="mt-1 hidden gap-1 group-focus-within:flex group-hover:flex">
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
                  {onReact && <SmilePlus className="h-3.5 w-3.5 self-center text-muted-foreground" aria-hidden />}
                  {onReply && (
                    <button
                      type="button"
                      aria-label="Reply to this message"
                      onClick={() => onReply(m)}
                      className="flex items-center gap-1 rounded px-1 text-xs text-muted-foreground hover:bg-muted"
                    >
                      <Reply className="h-3 w-3" aria-hidden /> Reply
                    </button>
                  )}
                </div>
              )}
            </div>
            {isAgent && (
              <div className="flex-shrink-0 h-6 w-6 rounded-full bg-muted flex items-center justify-center text-[10px]">
                <Avatar className="h-4 w-4">
                  <AvatarFallback className="bg-muted"><User /></AvatarFallback>
                </Avatar>
              </div>
            )}
            <span
              className={`text-[10px] mt-1 block ${
                isAgent ? 'text-right' : 'text-left'
              } text-muted-foreground`}
            >
              {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              {m.deliveryStatus && (
                <span
                  className={m.deliveryStatus === 'FAILED' ? 'text-destructive' : ''}
                  title={m.deliveryError ?? undefined}
                >
                  {' · '}
                  {DELIVERY_LABELS[m.deliveryStatus] ?? m.deliveryStatus}
                </span>
              )}
            </span>
          </div>
        )
      })}
    </div>
  )
}
