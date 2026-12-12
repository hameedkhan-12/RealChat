import React from 'react'
import {
  FiBookOpen,
  FiCalendar,
  FiCheckSquare,
  FiClock,
  FiColumns,
  FiGitBranch,
  FiGrid,
  FiHome,
  FiMessageSquare,
  FiSettings,
  FiTarget,
  FiUsers,
} from 'react-icons/fi'
import ChatIcon from '@/icons/chat-icon'
import HelpDeskIcon from '@/icons/help-desk-icon'
import StarIcon from '@/icons/star-icon'
import TimerIcon from '@/icons/timer-icon'

type SIDE_BAR_MENU_PROPS = { label: string; icon: React.ReactNode; path: string }

const ICON = 'h-5 w-5 shrink-0'

export const SIDE_BAR_MENU: SIDE_BAR_MENU_PROPS[] = [
  { label: 'Dashboard', icon: <FiGrid className={ICON} />, path: 'dashboard' },
  { label: 'Conversations', icon: <FiMessageSquare className={ICON} />, path: 'conversations' },
  { label: 'Projects', icon: <FiHome className={ICON} />, path: 'projects' },
  { label: 'Flow Builder', icon: <FiGitBranch className={ICON} />, path: 'flow' },
  { label: 'Knowledge', icon: <FiBookOpen className={ICON} />, path: 'knowledge' },
  { label: 'Leads', icon: <FiTarget className={ICON} />, path: 'leads' },
  { label: 'Pipeline', icon: <FiColumns className={ICON} />, path: 'pipeline' },
  { label: 'Follow-ups', icon: <FiCheckSquare className={ICON} />, path: 'follow-ups' },
  { label: 'Team', icon: <FiUsers className={ICON} />, path: 'team' },
  { label: 'Settings', icon: <FiSettings className={ICON} />, path: 'settings' },
  { label: 'Appointments', icon: <FiCalendar className={ICON} />, path: 'appointments' },
  { label: 'Availability', icon: <FiClock className={ICON} />, path: 'availability' },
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