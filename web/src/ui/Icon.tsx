import type { ReactNode } from 'react'

export function Icon({ size = 18, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox='0 0 24 24'
      fill='none'
      stroke='currentColor'
      strokeWidth='1.8'
      strokeLinecap='round'
      strokeLinejoin='round'
      aria-hidden='true'
    >
      {children}
    </svg>
  )
}

export function HistoryIcon() {
  return (
    <Icon>
      <path d='M3 4v5h5M3.5 9a9 9 0 1 1 .6 7M12 7v5l3.5 2' />
    </Icon>
  )
}

export function HelpIcon() {
  return (
    <Icon size={16}>
      <circle cx='12' cy='12' r='10' />
      <path d='M9 9a3 3 0 1 1 4.5 2.6Q12 12.4 12 14m0 3v.1' />
    </Icon>
  )
}
