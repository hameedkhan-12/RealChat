'use client'
import * as TabsPrimitive from '@radix-ui/react-tabs'
import { ArrowRight, Bell, Globe, MessageCircle, Repeat, Sparkles, Webhook, type LucideIcon } from 'lucide-react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useSettings } from '@/hooks/settings/use-settings'
import React from 'react'
import { DomainUpdate } from './domain-update'
import Link from 'next/link'
import EditChatbotIcon from './edit-chatbot-icon'
import BotCustomization from './bot-customization'
import BotLivePreview from './bot-preview'
import dynamic from 'next/dynamic'
import { Button } from '@/components/ui/button'
import { Loader } from '@/components/loader'
import { CommunicationSettings } from './communication-settings'
import { VisitorOptionsSettings } from './visitor-options'
import { CrmWebhooks } from './crm-webhooks'
import { MetaConversions } from './meta-conversions'
import { AiAgentSettings } from './ai-agent'
import { FollowUpSettings } from './follow-ups'

const WelcomeMessage = dynamic(() => import('./greetings-message').then((m) => m.default), { ssr: false })

type Props = {
  id: string
  name: string
  plan?: string
  chatBot: {
    id: string
    icon?: string | null
    avatarUrl?: string | null
    welcomeMessage: string | null
    background?: string | null
    primaryColor?: string | null
    textColor?: string | null
    startMenuEnabled?: boolean
    bookingEnabled?: boolean
    handoffEnabled?: boolean
    offlineMessage?: string | null
  } | null
  role?: 'OWNER' | 'AGENT'
  notifications?: {
    notificationEmails: string[]
    whatsappLeadRecipients: string[]
    notifyNewLeadEmail: boolean
    notifyNewLeadWhatsApp: boolean
    notifyLeadAssigned: boolean
    notifyFollowUpReminders: boolean
    sendVisitorConfirmation: boolean
  }
  whatsapp?: {
    isActive: boolean
    phoneNumberId: string
    businessAccountId: string | null
    displayPhoneNumber: string | null
  } | null
}

const SettingsForm = ({ id, name, chatBot, role = 'AGENT', notifications, whatsapp }: Props) => {
  const { register, onUpdateSettings, errors, onDeleteDomain, deleting, loading, setValue, watch } = useSettings(id)
  const icon = chatBot?.icon ?? chatBot?.avatarUrl ?? null
  const theme = chatBot?.background ?? chatBot?.primaryColor ?? '#FFFFFF'
  const text = chatBot?.textColor ?? '#000000'
  const currentTheme = watch('background') || theme
  const currentTextColor = watch('textColor') || text
  const currentWelcome = watch('welcomeMessage') || chatBot?.welcomeMessage || ''

  const owner = role === 'OWNER'
  const sections = SECTIONS.filter((section) => !section.ownerOnly || owner)
  const [tab, setTab] = useSettingsTab(sections.map((section) => section.id))
  const saveBar = (
    <div className="flex justify-end border-t pt-5">
      <Button type="submit" className="min-w-28"><Loader loading={loading}>Save changes</Loader></Button>
    </div>
  )

  return (
    <form onSubmit={onUpdateSettings}>
      <TabsPrimitive.Root value={tab} onValueChange={setTab} orientation="vertical" className="grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-10">
        <TabsPrimitive.List aria-label="Settings sections" className="-mx-4 flex gap-1 overflow-x-auto border-b px-4 pb-2 lg:sticky lg:top-0 lg:mx-0 lg:flex-col lg:self-start lg:border-b-0 lg:px-0 lg:pb-0">
          {sections.map(({ id: value, label, icon: Icon }) => (
            <TabsPrimitive.Trigger
              key={value}
              value={value}
              type="button"
              className="flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:bg-primary/10 data-[state=active]:text-primary"
            >
              <Icon className="size-4 shrink-0" aria-hidden />
              {label}
            </TabsPrimitive.Trigger>
          ))}
        </TabsPrimitive.List>

        <div className="min-w-0">
          {/* forceMount keeps every section's unsaved input when switching tabs. */}
          <Section value="general" tab={tab} title="General" description="Your website's address and the code that installs the chat widget.">
            <DomainUpdate name={name} register={register} errors={errors} />
            <Link
              href="/embed"
              className="flex items-center justify-between gap-4 rounded-xl border bg-card p-4 shadow-xs transition-colors hover:bg-accent/50"
            >
              <span>
                <span className="block text-sm font-semibold">Install the chat widget</span>
                <span className="block text-sm text-muted-foreground">Get the embed code, allowed websites and a direct chat link.</span>
              </span>
              <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
            {saveBar}
            {owner && (
              <div className="mt-10 rounded-xl border border-destructive/30 bg-destructive/5 p-5">
                <h3 className="font-semibold text-destructive">Delete this website</h3>
                <p className="mt-1 text-sm text-muted-foreground">Removes its widget, conversations, leads and settings. This cannot be undone.</p>
                <Button onClick={onDeleteDomain} variant="destructive" type="button" className="mt-4"><Loader loading={deleting}>Delete website</Loader></Button>
              </div>
            )}
          </Section>

          <Section value="widget" tab={tab} title="Chat widget" description="How the widget looks to visitors, and what they can do in it.">
            <div className="grid items-start gap-8 xl:grid-cols-2">
              <div className="order-last flex flex-col gap-5 xl:order-first">
                <EditChatbotIcon chatBot={chatBot as any} register={register} errors={errors} />
                <WelcomeMessage message={chatBot?.welcomeMessage!} register={register} errors={errors} />
                <BotCustomization register={register} errors={errors} setValue={setValue} watch={watch} initialBackground={theme} initialTextColor={text} />
              </div>
              <div className="flex justify-center rounded-xl border bg-muted/40 py-6 xl:sticky xl:top-4">
                <BotLivePreview domainName={name} botIcon={icon} themeColor={currentTheme} textColor={currentTextColor} welcomeMessage={currentWelcome} />
              </div>
            </div>
            {saveBar}
            <div className="mt-8 border-t pt-8">
              <VisitorOptionsSettings
                domainId={id}
                canEdit={owner}
                initial={{
                  startMenuEnabled: chatBot?.startMenuEnabled ?? true,
                  bookingEnabled: chatBot?.bookingEnabled ?? true,
                  handoffEnabled: chatBot?.handoffEnabled ?? true,
                  offlineMessage: chatBot?.offlineMessage ?? null,
                }}
              />
            </div>
          </Section>

          <Section value="ai" tab={tab}>
            <AiAgentSettings domainId={id} canEdit={owner} />
          </Section>

          <Section value="follow-ups" tab={tab}>
            <FollowUpSettings domainId={id} canEdit={owner} />
          </Section>

          <Section value="notifications" tab={tab}>
            {notifications ? (
              <CommunicationSettings domainId={id} role={role} notifications={notifications} whatsapp={whatsapp ?? null} />
            ) : (
              <p className="text-sm text-muted-foreground">Notification settings are not available.</p>
            )}
          </Section>

          {owner && (
            <Section value="integrations" tab={tab}>
              <CrmWebhooks domainId={id} />
              <div className="my-8 border-t" />
              <MetaConversions domainId={id} />
            </Section>
          )}
        </div>
      </TabsPrimitive.Root>
    </form>
  )
}

const SECTIONS: { id: string; label: string; icon: LucideIcon; ownerOnly?: boolean }[] = [
  { id: 'general', label: 'General', icon: Globe },
  { id: 'widget', label: 'Chat widget', icon: MessageCircle },
  { id: 'ai', label: 'AI sales agent', icon: Sparkles },
  { id: 'follow-ups', label: 'Follow-ups', icon: Repeat },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'integrations', label: 'Integrations', icon: Webhook, ownerOnly: true },
]

/** Current section, kept in ?tab= so a link can open a section directly. */
function useSettingsTab(ids: string[]): [string, (value: string) => void] {
  const params = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const requested = params.get('tab')
  const tab = requested && ids.includes(requested) ? requested : ids[0]!
  const setTab = (value: string) => {
    const next = new URLSearchParams(params.toString())
    next.set('tab', value)
    router.replace(`${pathname}?${next.toString()}`, { scroll: false })
  }
  return [tab, setTab]
}

/** One settings section. Sections that bring their own heading omit title. */
function Section({ value, tab, title, description, children }: { value: string; tab: string; title?: string; description?: string; children: React.ReactNode }) {
  return (
    <TabsPrimitive.Content value={value} forceMount hidden={tab !== value} className="focus-visible:outline-none">
      {title && (
        <header className="mb-6">
          <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
        </header>
      )}
      <div className="space-y-6">{children}</div>
    </TabsPrimitive.Content>
  )
}

export default SettingsForm