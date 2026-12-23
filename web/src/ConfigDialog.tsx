import { marketNow } from './market-time.ts'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { SettingsDialog } from './SettingsDialog'
import { configLabels as labels, configModules as modules, parseConfig, serializeConfig, type Config, type Module } from './config-transfer'
import { copy } from './copy'
import { SendConfig } from './SendConfig'
import type { useConfigScreen } from './use-config-screen'
import { configEvents } from './config-socket'
import './styles/config-dialog.css'

function summaries({ theme, layout, watchlist, hiddenAnomalies, rules, speech, stockIndicators }: Partial<Config>) {
  return {
    theme: theme && copy.controls.themes[theme],
    layout: layout && copy.controls.modes[layout],
    watchlist: watchlist && watchlist.length + ' 只',
    hiddenAnomalies: hiddenAnomalies && (hiddenAnomalies.length ? '已关闭 ' + hiddenAnomalies.length + ' 种' : '全部开启'),
    rules: rules && rules.length + ' 条',
    speech: speech && (speech.voice ? speech.speed + '×' : '关闭'),
    stockIndicators: stockIndicators && ([
      stockIndicators.ma && 'MA', stockIndicators.bbi && 'BBI',
    ].filter(Boolean).join(' · ') || '关闭'),
  }
}

function download(text: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const { ASHBOARD_BUILD_VERSION: tag, ASHBOARD_GIT_COMMIT: commit } = import.meta.env
  const version = commit ? `${tag}-${commit.slice(0, 10)}` : tag
  const time = new Date(marketNow()).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' })
    .replace(' ', '_').replaceAll(':', '')
  link.download = `ashboard-${version}-${time}.json`
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

const modes = ['导出', '导入', '发送', '接收'] as const
type Mode = typeof modes[number]

function ReceiveConfig({ onReceive }: { onReceive: (text: string) => void }) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const receive = useEffectEvent(onReceive)
  useEffect(() => configEvents({ mode: 'temporary' }, message => {
    switch (message.event) {
      case 'code': setCode(message.data); break
      case 'config': receive(message.data); break
      case 'expired': setError('接收码已过期'); break
      case 'rejected': setError('接收请求被拒绝'); break
      case 'disconnected': setCode('')
    }
  }), [attempt])

  return <div className="config-receive" role="status">
    {error ? <>{error} <button className="alert-save" onClick={() => {
      setCode('')
      setError('')
      setAttempt(attempt + 1)
    }}>重新接收</button></> : code ? <>
      在另一台设备的「发送」中输入接收码
      <strong>{code}</strong>
      2 分钟内有效，收到后自动应用
    </> : '正在获取接收码…'}
  </div>
}

type Props = {
  screen: ReturnType<typeof useConfigScreen>
  onReceive: (text: string, allowed: Module[]) => void
  current: Config
  onClose: () => void
  onImport: (config: Partial<Config>) => void
}

export function ConfigDialog({ current, onClose, onImport, screen, onReceive }: Props) {
  const file = useRef<HTMLInputElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const [mode, setMode] = useState<Mode>('导出')
  const importing = mode === '导入'
  const sending = mode === '发送'
  const receiving = mode === '接收'
  const [outgoing, setOutgoing] = useState(modules)
  const [input, setInput] = useState('')
  const [parsed, setParsed] = useState<Partial<Config>>({})
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [included, setIncluded] = useState(modules)
  const [restore, setRestore] = useState(modules)
  const source = importing ? parsed : current
  const details = summaries(source)
  const checked = importing ? restore : sending ? outgoing : receiving ? screen.allowed : included
  const selected = modules.filter(key => key in source && checked.includes(key))
  const config = Object.fromEntries(selected.map(key => [key, source[key]]))
  let text = importing ? input : ''
  let exportError = ''
  if (!importing && !receiving && selected.length) {
    try {
      text = serializeConfig(config)
    } catch (e) {
      exportError = (e as Error).message
    }
  }

  function readText(value: string) {
    setInput(value)
    setError('')
    try {
      setParsed(value.trim() ? parseConfig(value) : {})
    } catch (e) {
      setParsed({})
      setError((e as Error).message)
    }
  }

  async function readFile(files: FileList) {
    setMode('导入')
    readText('')
    if (files.length !== 1) {
      setError('请选择一个配置文件')
      return
    }
    try {
      readText(await files[0]!.text())
    } catch {
      setError('无法读取文件，请重新选择')
    }
  }

  async function copyText() {
    try {
      await navigator.clipboard.writeText(text)
      setMessage('已复制')
    } catch {
      area.current?.select()
      setMessage('已选中文本，请手动复制')
    }
  }

  return <SettingsDialog title="配置管理" onClose={onClose}
    onDragOver={event => {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault()
    }}
    onDrop={event => {
      if (!event.dataTransfer.files.length) return
      event.preventDefault()
      void readFile(event.dataTransfer.files)
    }}
    controls={
      <div className="alert-scopes config-modes" role="group" aria-label="配置操作">
        {modes.map(item => <button key={item} aria-pressed={mode === item}
          onClick={() => { setMode(item); setMessage('') }}>{item}</button>)}
      </div>
    }>
    {receiving && <p className="config-permissions">允许自动覆盖的模块</p>}
    <div className="config-modules" role="group" aria-label={mode + '模块'}>
      {modules.map(key => <label key={key}>
        <input type="checkbox" checked={selected.includes(key)} disabled={!(key in source)}
          onChange={event => {
            const next = event.target.checked ? [...checked, key] : checked.filter(item => item !== key)
            if (receiving) screen.update({ allowed: next })
            else if (sending) setOutgoing(next)
            else if (importing) setRestore(next)
            else setIncluded(next)
            setMessage('')
          }} />
        {labels[key]}<small>{details[key]}</small>
      </label>)}
    </div>
    {receiving && <>
      <div className="alert-actions config-actions">
        <label><input type="checkbox" checked={screen.enabled}
          onChange={event => screen.update({ enabled: event.target.checked })} /> 大屏接收</label>
        {screen.enabled && <>
          <input className="config-code" aria-label="大屏名称" value={screen.name} maxLength={32}
            onChange={event => screen.update({ name: event.target.value })} />
          <small>{screen.id ? '在线 · 关闭窗口后仍可接收' : '尚未连接'}</small>
          <button onClick={() => { screen.revoke(); setMessage('已解除全部配对') }}>解除全部配对</button>
        </>}
      </div>
      {message && <small role="status">{message}</small>}
      {!screen.enabled && (selected.length
        ? <ReceiveConfig onReceive={value => onReceive(value, selected)} />
        : <p>请先选择允许覆盖的模块</p>)}
      {screen.enabled && screen.pairing && <div className="config-receive">配对码<strong>{screen.pairing}</strong></div>}
    </>}
    {exportError && <small role="alert">{exportError}</small>}
    {sending && <SendConfig text={text} ownId={screen.id} />}
    {(importing || mode === '导出') && <>
      <textarea className="config-text" ref={area} aria-label={importing ? '导入配置文本' : '导出配置文本'}
        readOnly={!importing} spellCheck={false} value={text} onChange={event => readText(event.target.value)}
        placeholder={importing ? '粘贴 JSON 配置，或拖入 .json / .txt 文件' : '请选择要导出的模块'} />
      <div className="alert-actions config-actions">
        {importing ? <>
          <small role="status" data-error={!!error}>{error || (selected.length ? '将覆盖所选模块' : '')}</small>
          <input type="file" hidden ref={file} accept=".txt,.json,text/plain,application/json"
            onChange={event => {
              if (event.target.files?.length) void readFile(event.target.files)
              event.target.value = ''
            }} />
          <button onClick={() => file.current?.click()}>选择文件</button>
          <button className="alert-save" disabled={!selected.length} onClick={() => onImport(config)}>确认导入</button>
        </> : <>
          <small role="status">{message || '拖入文件可切换到导入'}</small>
          <button disabled={!text} onClick={() => download(text)}>下载文件</button>
          <button className="alert-save" disabled={!text} onClick={copyText}>复制文本</button>
        </>}
      </div>
    </>}
  </SettingsDialog>
}
