import { formatRecipeSummary } from '../alerts/alert-batch'
import { ConfirmButton } from '../ui/ConfirmButton'
import { marketNow } from '../market/market-time.ts'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { SettingsDialog } from '../ui/SettingsDialog'
import {
  buildMigrationPrompt, configLabels as labels, configModules as modules, ConfigVersionError,
  parseConfig, serializeConfig, type Config, type Module,
} from './config-transfer'
import { copy } from '../copy'
import { readLegacyConfigs, removeLegacyConfig } from './preferences'
import { SendConfig } from './SendConfig'
import type { useConfigScreen } from './use-config-screen'
import { configEvents } from './config-socket'
import '../styles/config-dialog.css'

function summaries({ theme, layout, watchlist, hiddenAnomalies, marketAnomalies, rules, watchTemplate, speech, stockIndicators }: Partial<Config>) {
  const templateItems = watchTemplate && formatRecipeSummary(watchTemplate)
  return {
    theme: theme && copy.controls.themes[theme],
    layout: layout && copy.controls.modes[layout],
    watchlist: watchlist && watchlist.length + ' 只',
    hiddenAnomalies: hiddenAnomalies && (hiddenAnomalies.length ? '已关闭 ' + hiddenAnomalies.length + ' 种' : '全部开启'),
    marketAnomalies: marketAnomalies && marketAnomalies.types.length + ' 种',
    rules: rules && rules.length + ' 条',
    watchTemplate: templateItems && (templateItems.length ? templateItems.length + ' 项' : '未设置'),
    speech: speech && (speech.voice ? speech.speed + '×' : '关闭'),
    stockIndicators: stockIndicators && ([
      stockIndicators.ma && 'MA', stockIndicators.bbi && 'BBI',
    ].filter(Boolean).join(' · ') || '关闭'),
  }
}

function migrationText(raw: string, sourceVersion?: number, failedModules?: readonly Module[]) {
  const {
    ASHBOARD_REPOSITORY_URL: repositoryUrl,
    ASHBOARD_GIT_COMMIT: commit,
    ASHBOARD_BUILD_VERSION: tag,
  } = import.meta.env
  return buildMigrationPrompt({ raw, sourceVersion, failedModules, repositoryUrl, ref: commit || tag })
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

const baseModes = ['导出', '导入', '发送', '接收'] as const
type Mode = typeof baseModes[number] | '旧版'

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

  function retry() {
    setCode('')
    setError('')
    setAttempt(attempt + 1)
  }

  return <div className="config-receive" role="status">
    {error ? <>{error} <button className="alert-save" onClick={retry}>重新接收</button></> : <>
      在另一台设备的「发送」中输入接收码
      <strong aria-busy={!code} aria-label={code ? undefined : '正在获取接收码'}>{code}</strong>
      2 分钟内有效，收到后自动应用
    </>}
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
  const [legacy, setLegacy] = useState(readLegacyConfigs)
  const [legacyKey, setLegacyKey] = useState(() => legacy[0]?.key ?? '')
  const [mode, setMode] = useState<Mode>('导出')
  const importing = mode === '导入'
  const [selections, setSelections] = useState({ 导出: modules, 导入: modules, 发送: modules })
  const [input, setInput] = useState('')
  const [parsed, setParsed] = useState<Partial<Config>>({})
  const [mismatchVersion, setMismatchVersion] = useState<number>()
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const source = importing ? parsed : current
  const details = summaries(source)
  const checked = mode === '接收' ? screen.allowed : mode === '旧版' ? [] : selections[mode]
  const selected = modules.filter(key => key in source && checked.includes(key))
  const config = Object.fromEntries(selected.map(key => [key, source[key]]))
  const activeLegacy = legacy.find(item => item.key === legacyKey) ?? legacy[0]
  const modes: readonly Mode[] = legacy.length ? [...baseModes, '旧版'] : baseModes
  const legacyNeedsAttention = legacy.some(item => item.malformed || item.failedModules.length > 0)
  let text = importing ? input : ''
  let exportError = ''
  if ((mode === '导出' || mode === '发送') && selected.length) {
    try {
      text = serializeConfig(config)
    } catch (e) {
      exportError = (e as Error).message
    }
  }

  function readText(value: string) {
    setInput(value)
    setError('')
    setMessage('')
    setMismatchVersion(undefined)
    try {
      setParsed(value.trim() ? parseConfig(value) : {})
    } catch (e) {
      setParsed({})
      if (e instanceof ConfigVersionError) setMismatchVersion(e.version)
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

  async function copyContent(content: string, done: string, selectFallback = false) {
    try {
      await navigator.clipboard.writeText(content)
      setMessage(done)
    } catch {
      if (selectFallback) {
        area.current?.select()
        setMessage('已选中文本，请手动复制')
      } else {
        setMessage('复制失败，请检查剪贴板权限')
      }
    }
  }

  function deleteLegacy(key: string) {
    removeLegacyConfig(key)
    const remaining = readLegacyConfigs()
    setLegacy(remaining)
    setMessage('')
    if (!remaining.length) {
      setLegacyKey('')
      setMode('导出')
      return
    }
    setLegacyKey(remaining[0]!.key)
  }

  function selectModule(key: Module, include: boolean) {
    if (mode === '旧版') return
    const next = include ? [...checked, key] : checked.filter(item => item !== key)
    if (mode === '接收') screen.update({ allowed: next })
    else setSelections({ ...selections, [mode]: next })
    setMessage('')
  }

  function dropFile(event: React.DragEvent<HTMLDialogElement>) {
    if (!event.dataTransfer.files.length) return
    event.preventDefault()
    void readFile(event.dataTransfer.files)
  }

  function pickFile(event: React.ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    if (input.files?.length) void readFile(input.files)
    input.value = ''
  }

  function receiver() {
    return <>
      <div className="config-permissions">
        <small>允许自动覆盖所选模块</small>
        <label><input type="checkbox" checked={screen.enabled}
          onChange={event => { setMessage(''); screen.update({ enabled: event.target.checked }) }} /> 大屏接收</label>
      </div>
      <div className="config-receiver">
        {screen.enabled ? <>
          <input className="config-code" aria-label="大屏名称" placeholder="大屏名称" value={screen.name} maxLength={32}
            onChange={event => screen.update({ name: event.target.value })} />
          <small role="status">{screen.id ? '在线 · 关闭窗口后仍可接收' : '尚未连接'}</small>
          <button className="config-revoke" onClick={() => { screen.revoke(); setMessage('已解除全部配对') }}>
            解除全部配对
          </button>
          {message && <small role="status">{message}</small>}
          {screen.pairing && <div className="config-receive">配对码<strong>{screen.pairing}</strong></div>}
        </> : selected.length
          ? <ReceiveConfig onReceive={value => onReceive(value, selected)} />
          : <p>请先选择允许覆盖的模块</p>}
      </div>
    </>
  }

  function legacyConfig() {
    if (!activeLegacy) return null
    return <>
      {legacy.length > 1 && <div className="config-targets" role="group" aria-label="旧版配置版本">
        {legacy.map(item => <button key={item.key} type="button" aria-pressed={item.key === activeLegacy.key}
          onClick={() => { setLegacyKey(item.key); setMessage('') }}>
          v{item.version}
          {(item.malformed || item.failedModules.length > 0) && <small>待转换</small>}
        </button>)}
      </div>}
      <p className="config-legacy-note">
        v{activeLegacy.version} · {activeLegacy.malformed ? '配置文本格式无效'
          : activeLegacy.failedModules.length
            ? '未自动沿用：' + activeLegacy.failedModules.map(key => labels[key]).join('、')
            : '所有模块均已自动沿用'}
      </p>
      <textarea className="config-text" ref={area} aria-label="旧版配置原文"
        readOnly spellCheck={false} value={activeLegacy.formatted} />
      <div className="alert-actions config-actions">
        <small role="status">{message || '旧版配置会保留至手动清除'}</small>
        <ConfirmButton question={`清除本地 v${activeLegacy.version} 旧版配置？`}
          note="仅移除浏览器中保留的旧版配置原文，不影响当前配置。" confirm="清除"
          onConfirm={() => deleteLegacy(activeLegacy.key)}>清除</ConfirmButton>
        <button onClick={() => copyContent(activeLegacy.formatted, '已复制旧版原文', true)}>复制原文</button>
        <button className="alert-save" onClick={() => copyContent(
          migrationText(activeLegacy.formatted, activeLegacy.version, activeLegacy.failedModules),
          '已复制，可直接发给 AI 转换',
        )}>复制给 AI 转换</button>
      </div>
    </>
  }

  function textEditor() {
    return <>
      <textarea className="config-text" ref={area} aria-label={importing ? '导入配置文本' : '导出配置文本'}
        readOnly={!importing} spellCheck={false} value={text} onChange={event => readText(event.target.value)}
        placeholder={importing ? '粘贴 JSON 配置，或拖入 .json / .txt 文件' : '请选择要导出的模块'} />
      <div className="alert-actions config-actions">
        {importing ? <>
          <small role="status" data-error={!!error && !message}>{message || error || (selected.length ? '将覆盖所选模块' : '')}</small>
          <input type="file" hidden ref={file} accept=".txt,.json,text/plain,application/json"
            onChange={pickFile} />
          {mismatchVersion !== undefined && <button onClick={() => copyContent(
            migrationText(input, mismatchVersion),
            '已复制，可直接发给 AI 转换',
          )}>复制给 AI 转换</button>}
          <button onClick={() => file.current?.click()}>选择文件</button>
          <button className="alert-save" disabled={!selected.length} onClick={() => onImport(config)}>确认导入</button>
        </> : <>
          <small role="status">{message || '拖入文件可切换到导入'}</small>
          <button disabled={!text} onClick={() => download(text)}>下载文件</button>
          <button className="alert-save" disabled={!text} onClick={() => copyContent(text, '已复制', true)}>复制文本</button>
        </>}
      </div>
    </>
  }

  function content() {
    switch (mode) {
      case '旧版': return legacyConfig()
      case '接收': return receiver()
      case '发送': return <SendConfig text={text} ownId={screen.id} />
      case '导出':
      case '导入': return textEditor()
    }
  }

  const controls = <div className="alert-scopes config-modes" role="group" aria-label="配置操作">
    {modes.map(item => <button key={item} aria-pressed={mode === item}
      data-attention={item === '旧版' && legacyNeedsAttention ? 'true' : undefined}
      onClick={() => { setMode(item); setMessage('') }}>{item}</button>)}
  </div>

  return <SettingsDialog title="配置管理" onClose={onClose} controls={controls} onDrop={dropFile}
    onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}>
    {mode !== '旧版' && <div className="config-modules" role="group" aria-label={mode + '模块'}>
      {modules.map(key => <label key={key}>
        <input type="checkbox" checked={selected.includes(key)} disabled={!(key in source)}
          onChange={event => selectModule(key, event.target.checked)} />
        {labels[key]}<small>{details[key]}</small>
      </label>)}
    </div>}
    {exportError && <small role="alert">{exportError}</small>}
    {content()}
  </SettingsDialog>
}
