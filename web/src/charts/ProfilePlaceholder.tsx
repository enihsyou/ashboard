import type { ReactNode } from 'react'
import { ProfileActions } from './ProfileActions'
import './price-profile.css'

export function ProfilePlaceholder({
  periods,
  steps,
  views,
  children,
}: {
  periods?: ReactNode
  steps?: ReactNode
  views?: ReactNode
  children?: ReactNode
}) {
  return (
    <>
      <div className='profile-line profile-tools'>
        <div className='profile-controls'>
          {periods ?? <i className='profile-skeleton' />}
          {steps ?? <i className='profile-skeleton' />}
        </div>
        <ProfileActions />
      </div>
      {views ?? (
        <div className='profile-line profile-views'>
          <i className='profile-skeleton' />
        </div>
      )}
      <div className='profile-line profile-summary'>
        <i className='profile-skeleton' />
      </div>
      <div className='profile-line profile-legend' />
      <div className='profile-map profile-placeholder' role='status'>
        {children ?? '正在核对成交明细…'}
      </div>
      <div className='profile-detail'>
        <div className='profile-line'>
          <i className='profile-skeleton' />
        </div>
        <div className='profile-time profile-skeleton' />
        <div className='profile-axis' />
      </div>
    </>
  )
}
