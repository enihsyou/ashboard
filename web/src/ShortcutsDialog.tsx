import { breadthLabels, chartTitles, copy, dialogs } from './copy'
import { SettingsDialog } from './ui/SettingsDialog'
import { ignoreKey } from './keyboard-nav'
import './styles/shortcuts.css'

const groups = {
  移动与焦点: [
    ['↑ ↓ ← →', '按位置移动，首次定位主指数'],
    ['Tab', '下一项'],
    ['Shift + Tab', '上一项'],
    ['↑ ↓', `逐行浏览${copy.rankingList}和异动`],
    ['Esc', '退出当前操作，再按清除焦点'],
  ],
  板面切换: [
    ['空格', '副指数与主图交换'],
    ['空格', `切换${breadthLabels.counts}图、资金分档或成交额视图`],
    ['空格 Enter', `${breadthLabels.counts}行固定分布，涨跌停行叠加曲线`],
    ['空格', '锁定或解锁海外轮播'],
    ['[ ]', '上一个或下一个海外市场'],
    ['Enter', '进入海外切换，用 ← → 选市场'],
  ],
  图表明细与直达: [
    ['Enter', `查看图表明细，在股票行打开${chartTitles.candles}`],
    ['← →', '逐分钟或逐档查看'],
    ['Home End', '跳到首尾'],
    ['P', '暂停或恢复实时更新'],
    ['R', copy.review],
    [',', copy.settings],
    ['?', `打开或关闭${dialogs.shortcuts}`],
  ],
} as const

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  function closeShortcut(event: React.KeyboardEvent<HTMLDialogElement>) {
    if (event.key === '?' && !ignoreKey(event.nativeEvent)) {
      event.preventDefault()
      if (!event.repeat) onClose()
    }
  }

  return (
    <SettingsDialog title={dialogs.shortcuts} onClose={onClose} onKeyDown={closeShortcut}>
      <div className='shortcuts'>
        {Object.entries(groups).map(([title, entries]) => (
          <section key={title}>
            <h3>{title}</h3>
            {entries.map(([keys, action]) => (
              <p key={action}>
                <span>{keys.split(' ').map(key => (key === '+' ? ' + ' : <kbd key={key}>{key}</kbd>))}</span>
                {action}
              </p>
            ))}
          </section>
        ))}
      </div>
    </SettingsDialog>
  )
}
