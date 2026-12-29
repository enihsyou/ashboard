import { copy, dialogs } from '../copy'
import { useState } from 'react'
import { OverlayScrollbar } from '../ui/OverlayScrollbar'
import type { AlertEntry } from './alert-history'
import { speechStatusView } from './speech-status'
import { SettingsDialog } from '../ui/SettingsDialog'
import { SecurityName } from '../securities/SecurityChart'

const stamp = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})
const pageSize = 100

export function AlertHistory({ entries, onClose }: { entries: AlertEntry[]; onClose: () => void }) {
  const [visibleCount, setVisibleCount] = useState(pageSize)
  return (
    <SettingsDialog title={dialogs.history} onClose={onClose}>
      {entries.length ? (
        <ol className='alert-history'>
          {entries.slice(0, visibleCount).map(({ id, at, name, stockSymbol: symbol, kind, event, status }) => {
            const speech = speechStatusView(status)
            return (
              <li key={id}>
                <time dateTime={new Date(at).toISOString()}>{stamp.format(at)}</time>
                {symbol && kind ? (
                  <SecurityName symbol={symbol} kind={kind} name={name} />
                ) : (
                  <strong className='security-name-text'>{name}</strong>
                )}
                <span>
                  {event}
                  <small data-status={speech.tone}>{speech.text}</small>
                </span>
              </li>
            )
          })}
          {visibleCount < entries.length && (
            <li>
              <button type='button' onClick={() => setVisibleCount(count => count + pageSize)}>
                {copy.loadMore}
              </button>
            </li>
          )}
          <OverlayScrollbar list />
        </ol>
      ) : (
        <p className='alert-history-empty'>暂无报警记录</p>
      )}
    </SettingsDialog>
  )
}
