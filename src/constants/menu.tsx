import React from 'react'
import { BotIcon } from '@/icons/bot-icon'
import CalIcon from '@/icons/cal-icon'
import ChatIcon from '@/icons/chat-icon'
import DashboardIcon from '@/icons/dashboard-icon'
import DocumentsIcon from '@/icons/documents-icon'
import HelpDeskIcon from '@/icons/help-desk-icon'
import MoneyIcon from '@/icons/money-icon'
import PersonIcon from '@/icons/person-icon'
import SettingsIcon from '@/icons/settings-icon'
import StarIcon from '@/icons/star-icon'
import TimerIcon from '@/icons/timer-icon'

type SIDE_BAR_MENU_PROPS = { label: string; icon: React.ReactNode; path: string }

export const SIDE_BAR_MENU: SIDE_BAR_MENU_PROPS[] = [
  { label: 'Dashboard', icon: <DashboardIcon />, path: 'dashboard' },
  { label: 'Conversations', icon: <ChatIcon />, path: 'conversations' },
  { label: 'Projects', icon: <StarIcon />, path: 'projects' },
  { label: 'Flow Builder', icon: <BotIcon />, path: 'flow' },
  { label: 'Knowledge', icon: <DocumentsIcon />, path: 'knowledge' },
  { label: 'Leads', icon: <MoneyIcon />, path: 'leads' },
  { label: 'Pipeline', icon: <DashboardIcon />, path: 'pipeline' },
  { label: 'Follow-ups', icon: <CalIcon />, path: 'follow-ups' },
  { label: 'Team', icon: <PersonIcon />, path: 'team' },
  { label: 'Settings', icon: <SettingsIcon />, path: 'settings' },
  { label: 'Appointments', icon: <CalIcon />, path: 'appointments' },
  { label: 'Availability', icon: <TimerIcon />, path: 'availability' },
]

type TABS_MENU_PROPS = { label: string; icon?: React.ReactNode }

export const TABS_MENU: TABS_MENU_PROPS[] = [
  { label: 'unread' },
  { label: 'all' },
  { label: 'expired', icon: <TimerIcon /> },
  { label: 'starred', icon: <StarIcon /> },
]

export const HELP_DESK_TABS_MENU: TABS_MENU_PROPS[] = [{ label: 'help desk' }, { label: 'questions' }]
export const APPOINTMENT_TABLE_HEADER = ['Name', 'RequestedTime', 'Added Time', 'Domain']
export const EMAIL_MARKETING_HEADER = ['Id', 'Email', 'Answers', 'Domain']
export const BOT_TABS_MENU: TABS_MENU_PROPS[] = [{ label: 'chat', icon: <ChatIcon /> }, { label: 'helpdesk', icon: <HelpDeskIcon /> }]