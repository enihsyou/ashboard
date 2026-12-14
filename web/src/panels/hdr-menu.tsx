import type { HdrSettings } from '../preferences'
import '../styles/hdr.css'

const targets = [['price', '价格跳变'], ['bands', '放量区间'], ['names', '关注个股名']] as const

export function HdrMenu({ settings, supported, onChange }: {
  settings: HdrSettings
  supported: boolean
  onChange: (settings: HdrSettings) => void
}) {
  return <>
    <button className="developer-trigger" type="button" popoverTarget="hdr-menu">彩蛋模式</button>
    <section id="hdr-menu" popover="auto" className="developer-menu" aria-label="彩蛋模式">
      <div className="developer-title">
        <strong>彩蛋模式</strong>
        <button type="button" popoverTarget="hdr-menu" popoverTargetAction="hide" aria-label="关闭彩蛋模式">×</button>
      </div>
      <label className="clock-voice"><strong id="hdr-title">HDR</strong>
        <input type="checkbox" role="switch" checked={settings.enabled}
          onChange={event => onChange({ ...settings, enabled: event.target.checked })} />
      </label>
      <div className="clock-suboptions" role="group" aria-labelledby="hdr-title" aria-disabled={!settings.enabled}>
        <label className="clock-speed">
          激发亮度
          <input type="range" min={1} max={8} disabled={!settings.enabled} value={settings.gain}
            aria-label="激发亮度" aria-valuetext={`${settings.gain} 倍`}
            onChange={event => onChange({ ...settings, gain: event.target.valueAsNumber })} />
          <span>{settings.gain}×</span>
        </label>
        <fieldset disabled={!settings.enabled}>
          <legend>应用范围</legend>
          {targets.map(([key, label]) => <label key={key}>
            <input type="checkbox" checked={settings[key]}
              onChange={event => onChange({ ...settings, [key]: event.target.checked })} />
            <span>{label}</span>
          </label>)}
        </fieldset>
        {settings.enabled && !supported && <small role="status">当前屏幕或浏览器未启用 HDR</small>}
      </div>
    </section>
  </>
}
