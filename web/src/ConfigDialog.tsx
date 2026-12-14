import { useRef, useState } from 'react'
import { SettingsDialog } from './SettingsDialog'
import { parseConfig, serializeConfig, type Config } from './config-transfer'
import { copy } from './copy'
import './styles/config-dialog.css'

const labels = {
  theme: '主题', layout: '布局', watchlist: '自选股', hiddenAnomalies: '异动类型', rules: '报警规则',
  speech: '语音播报', stockIndicators: '个股指标',
}
type Module = keyof Config
const modules = Object.keys(labels) as Module[]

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
  const version = import.meta.env.ASHBOARD_BUILD_VERSION.replace(/ \((.+)\)$/, '-$1')
  const time = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' })
    .replace(' ', '_').replaceAll(':', '')
  link.download = `ashboard-${version}-${time}.json`
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

type Props = {
  current: Config
  onClose: () => void
  onImport: (config: Partial<Config>) => void
}

export function ConfigDialog({ current, onClose, onImport }: Props) {
  const file = useRef<HTMLInputElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const [importing, setImporting] = useState(false)
  const [input, setInput] = useState('')
  const [parsed, setParsed] = useState<Partial<Config>>({})
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [included, setIncluded] = useState(modules)
  const [restore, setRestore] = useState(modules)
  const source = importing ? parsed : current
  const details = summaries(source)
  const checked = importing ? restore : included
  const selected = modules.filter(key => key in source && checked.includes(key))
  const config = Object.fromEntries(selected.map(key => [key, source[key]]))
  const text = importing ? input : selected.length ? serializeConfig(config) : ''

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
    setImporting(true)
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

  return <SettingsDialog title="备份与恢复" onClose={onClose}
    onDragOver={event => {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault()
    }}
    onDrop={event => {
      if (!event.dataTransfer.files.length) return
      event.preventDefault()
      void readFile(event.dataTransfer.files)
    }}
    controls={
      <div className="alert-scopes" role="group" aria-label="配置操作">
        <button aria-pressed={!importing} onClick={() => { setImporting(false); setMessage('') }}>导出</button>
        <button aria-pressed={importing} onClick={() => setImporting(true)}>导入</button>
      </div>
    }>
    <div className="config-modules" role="group" aria-label={importing ? '导入模块' : '导出模块'}>
      {modules.map(key => <label key={key}>
        <input type="checkbox" checked={selected.includes(key)} disabled={!(key in source)}
          onChange={event => {
            const setSelected = importing ? setRestore : setIncluded
            setSelected(event.target.checked ? [...checked, key] : checked.filter(item => item !== key))
            setMessage('')
          }} />
        {labels[key]}<small>{details[key]}</small>
      </label>)}
    </div>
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
  </SettingsDialog>
}
