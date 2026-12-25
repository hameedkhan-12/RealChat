'use server'

import { client } from '@/lib/prisma'
import { redirect } from 'next/navigation'
import { requireUser, getSignedInClerk, loadAccount } from '@/lib/auth'
import { action } from '@/lib/action'
import { onGetAllAccountDomains } from '../settings'

export const onCompleteUserRegistration = async (fullname?: string) => {
  return action(async () => {
    const { user } = await requireUser()
    if (fullname && user.fullname !== fullname) {
      await client.user.update({ where: { id: user.id }, data: { fullname } })
    }
    return { status: 200, user: { fullname: user.fullname, id: user.id, type: user.type } }
  })
}

export const onLoginUser = async () => {
  const user = await getSignedInClerk()
  if (!user) redirect('/auth/sign-in')
  try {
    // One query for the user and their websites, shared with the page.
    const account = await loadAccount(user.id)
    if (!account) return { status: 404 }
    const { id, fullname, type } = account.user
    const domains = await onGetAllAccountDomains()
    return { status: 200, user: { id, fullname, type }, domain: domains?.domains ?? [] }
  } catch {
    return { status: 400 }
  }
}