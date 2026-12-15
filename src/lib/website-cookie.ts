/** Cookie holding the website chosen in the sidebar switcher. Safe to import on the client. */
export const WEBSITE_COOKIE = 'rc_website'
/** Cookie holding the sidebar's collapsed state, read on the server to avoid a layout shift. */
export const SIDEBAR_COOKIE = 'rc_sidebar'

const YEAR = 60 * 60 * 24 * 365

export function writeCookie(name: string, value: string) {
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${YEAR}; samesite=lax`
}

/**
 * Pages with unsaved edits register here so that switching website asks first,
 * the same way the browser asks before leaving the page.
 */
let unsaved = false
export function setUnsavedChanges(value: boolean) {
  unsaved = value
}
export function confirmDiscardUnsaved(): boolean {
  return !unsaved || window.confirm('You have unsaved changes. Discard them and switch website?')
}
