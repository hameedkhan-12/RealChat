'use client'

import { FiMoon, FiSun } from 'react-icons/fi'
import { useTheme } from '@/providers/theme-provider'

type Props = {
  size: 'max' | 'min'
}

/**
 * Theme switch for the dashboard. The resolved theme is applied as a class on
 * <html> by the ThemeProvider, so this only needs to flip the stored preference.
 */
export function ThemeToggle({ size }: Props) {
  const { resolvedTheme, setTheme } = useTheme()
  const dark = resolvedTheme === 'dark'
  const Icon = dark ? FiSun : FiMoon
  const label = dark ? 'Light mode' : 'Dark mode'

  const onClick = () => setTheme(dark ? 'light' : 'dark')

  if (size === 'min') {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={label}
        title={label}
        className="flex items-center justify-center rounded-lg py-2 my-1 text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors"
      >
        <Icon />
      </button>
    )
  }

  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-2 px-1 py-2 rounded-lg my-1 text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors"
    >
      <Icon /> {label}
    </button>
  )
}
