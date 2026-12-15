'use client'
import { createContext, useContext } from 'react'

export type Website = { id: string; name: string; icon: string | null }

type Value = { websites: Website[]; current: Website | null }

const WebsiteContext = createContext<Value>({ websites: [], current: null })

export function WebsiteProvider({ value, children }: { value: Value; children: React.ReactNode }) {
  return <WebsiteContext.Provider value={value}>{children}</WebsiteContext.Provider>
}

/** The website chosen in the sidebar switcher; client pages scope their data to it. */
export function useCurrentWebsite() {
  return useContext(WebsiteContext)
}
