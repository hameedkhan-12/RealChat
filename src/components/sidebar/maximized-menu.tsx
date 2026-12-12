import { SIDE_BAR_MENU } from '@/constants/menu'
import { FiLogOut, FiMenu, FiSmartphone } from 'react-icons/fi'
import Image from 'next/image'
import React from 'react'
import DomainMenu from './domain-menu'
import MenuItem from './menu-item'
import { ThemeToggle } from './theme-toggle'
import { useDomain } from '@/hooks/sidebar/use-domain'

type Props = {
  onExpand(): void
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

const MaxMenu = ({ current, domains, onExpand, onSignOut }: Props) => {
  const { isDomain } = useDomain()
  const selectedDomain = domains?.find((d) => d.name.split('.')[0] === isDomain)
  const domainQuery = selectedDomain ? `?domain=${selectedDomain.id}` : ''
  return (
    <div className="py-3 px-4 flex flex-col h-full">
      <div className="flex justify-between items-center">
        <Image
          src="/images/logo.png"
          alt="LOGO"
          sizes="100vw"
          className="w-auto h-auto"
          style={{
            width: '50%',
            height: 'auto',
          }}
          width={0}
          height={0}
        />
        <FiMenu
          className="cursor-pointer"
          onClick={onExpand}
        />
      </div>
      <div className="flex flex-col justify-between h-full pt-10">
        <div className="flex flex-col">
          <p className="text-xs text-muted-foreground mb-3">MENU</p>
          {SIDE_BAR_MENU.map((menu, key) => (
            <MenuItem
              size="max"
              {...menu}
              key={key}
              current={current}
              query={menu.path === 'flow' || menu.path === 'projects' ? domainQuery : undefined}
            />
          ))}
          <DomainMenu domains={domains} />
        </div>
        <div className="flex flex-col">
          <p className="text-xs text-muted-foreground mb-3">OPTIONS</p>
          <ThemeToggle size="max" />
          <MenuItem
            size="max"
            label="Sign out"
            icon={<FiLogOut />}
            onSignOut={onSignOut}
          />
          <MenuItem
            size="max"
            label="Mobile App"
            icon={<FiSmartphone />}
          />
        </div>
      </div>
    </div>
  )
}

export default MaxMenu
