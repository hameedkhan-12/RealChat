import Image from 'next/image'
import { cn } from '@/lib/utils'

/** The website's uploaded icon, or its first letter on a tinted tile. */
export function WebsiteAvatar({ name, icon, className }: { name: string; icon: string | null; className?: string }) {
  return (
    <span
      className={cn(
        'flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-primary/10 text-sm font-semibold uppercase text-primary ring-1 ring-inset ring-primary/15',
        className
      )}
      aria-hidden
    >
      {icon ? (
        <Image src={`https://ucarecdn.com/${icon}/`} alt="" width={32} height={32} className="size-full object-cover" />
      ) : (
        name.charAt(0)
      )}
    </span>
  )
}
