import { SIDE_BAR_MENU } from '@/constants/menu'
import React from 'react'
import { FiLogOut, FiSmartphone } from 'react-icons/fi'
import { MenuLogo } from '@/icons/menu-logo'
import MenuItem from './menu-item'
import DomainMenu from './domain-menu'
import { ThemeToggle } from './theme-toggle'
import { useDomain } from '@/hooks/sidebar/use-domain'

type MinMenuProps = {
  onShrink(): void
  current: string
  onSignOut(): void
  domains:
    | {
        id: string
        name: string
        icon: string | null
      }[]
    | null
    | undefined
}

export const MinMenu = ({
  onShrink,
  current,
  onSignOut,
  domains,
}: MinMenuProps) => {
  const { isDomain } = useDomain()
  const selectedDomain = domains?.find((d) => d.name.split('.')[0] === isDomain)
  const domainQuery = selectedDomain ? `?domain=${selectedDomain.id}` : ''
  return (
    <div className="p-3 flex flex-col items-center h-full">
      <span className="cursor-pointer">
        <MenuLogo onClick={onShrink} />
      </span>
      <div className="flex flex-col justify-between h-full pt-10">
        <div className="flex flex-col">
          {SIDE_BAR_MENU.map((menu, key) => (
            <MenuItem
              size="min"
              {...menu}
              key={key}
              current={current}
              query={menu.path === 'flow' || menu.path === 'projects' ? domainQuery : undefined}
            />
          ))}
          <DomainMenu
            min
            domains={domains}
          />
        </div>
        <div className="flex flex-col">
          <ThemeToggle size="min" />
          <MenuItem
            size="min"
            label="Sign out"
            icon={<FiLogOut />}
            onSignOut={onSignOut}
          />
          <MenuItem
            size="min"
            label="Mobile App"
            icon={<FiSmartphone />}
          />
        </div>
      </div>
    </div>
  )
}
