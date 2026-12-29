import { noticeText } from './alert-notice'
import type { Toast } from './use-alerts'

export function AlertStack({ toasts, dismiss, expire }: { toasts: Toast[]; dismiss: (id: number) => void; expire: (id: number) => void }) {
  return (
    <div className='alert-stack' role='status' aria-live='polite' aria-atomic='false'>
      {toasts.map(item => (
        <div key={item.id} className='alert-layer'>
          <div className='alert-toast' data-direction={item.direction}>
            <span className='alert-icon'>
              <svg
                width='22'
                height='22'
                viewBox='0 0 24 24'
                fill='none'
                stroke='currentColor'
                strokeWidth='2'
                strokeLinecap='round'
                strokeLinejoin='round'
                aria-hidden='true'
              >
                <path d='M2 12h5l3-8 4 16 3-8h5' />
              </svg>
              {item.tag && <span className='alert-tag'>{item.tag}</span>}
            </span>
            <div>
              {noticeText(item)}
              {item.error && <small>{item.error}</small>}
            </div>
            <button type='button' aria-label='关闭报警' onClick={() => dismiss(item.id)}>
              <svg viewBox='0 0 28 28' fill='none' stroke='currentColor' strokeWidth='1.6' aria-hidden='true'>
                <circle cx='14' cy='14' r='12' stroke='var(--rule)' />
                <circle cx='14' cy='14' r='12' pathLength='100' transform='rotate(-90 14 14)' onAnimationEnd={() => expire(item.id)} />
                <path d='m10 10 8 8m0-8-8 8' />
              </svg>
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
