import React from 'react'
import { UserButton } from '@clerk/nextjs'
import BreadCrumb from './bread-crumb'

/**
 * Page header bar. The right side is the signed-in user's account menu (profile, sign out).
 * It used to render a placeholder avatar loaded from github.com and two inert icons.
 */
const InfoBar = () => {
  return (
    <div className="mb-6 flex w-full items-center justify-between py-1 pr-4">
      <BreadCrumb />
      <UserButton />
    </div>
  )
}

export default InfoBar
