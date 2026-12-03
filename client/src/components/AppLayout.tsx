import type { ReactNode } from 'react'

type Props = {
  sidebar: ReactNode
  pinned?: ReactNode
  banner?: ReactNode
  children: ReactNode
}

export function AppLayout({ sidebar, pinned, banner, children }: Props) {
  return (
    <div className="flex h-full min-h-0 bg-white text-[#111]">
      {sidebar}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {pinned}
        {banner}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
      </div>
    </div>
  )
}
