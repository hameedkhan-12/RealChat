import { cn } from '@/lib/utils'
import Link from 'next/link'
import React from 'react'

type Props = {
  size: 'max' | 'min'
  label: string
  icon: React.ReactNode
  path?: string
  query?: string
  current?: string
  onSignOut?(): void
}

const MenuItem = ({ size, path, icon, label, query, current, onSignOut }: Props) => {
  switch (size) {
    case 'max':
      return (
        <Link
          onClick={onSignOut}
          className={cn(
            'flex items-center gap-2 px-1 py-2 rounded-lg my-1 transition-colors',
            !current
              ? 'text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
              : current == path
              ? 'bg-sidebar-primary text-sidebar-primary-foreground font-semibold shadow-sm'
              : 'text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
          )}
          href={path ? `/${path}${query ?? ''}` : '#'}
        >
          {icon} {label}
        </Link>
      )
    case 'min':
      return (
        <Link
          onClick={onSignOut}
          className={cn(
            'flex items-center justify-center rounded-lg py-2 my-1 transition-colors',
            !current
              ? 'text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
              : current == path
              ? 'bg-sidebar-primary text-sidebar-primary-foreground font-semibold shadow-sm'
              : 'text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
          )}
          href={path ? `/${path}${query ?? ''}` : '#'}
        >
          {icon}
        </Link>
      )
    default:
      return null
  }
}

export default MenuItem
