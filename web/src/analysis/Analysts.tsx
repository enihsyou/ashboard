import { useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { dialogs, copy } from '../copy'
import type { Analyst, AnalystList } from '../contract'
import { useJson } from '../use-json'
import { SettingsDialog } from '../ui/SettingsDialog'
import { ConfirmButton } from '../ui/ConfirmButton'
import { HistoryIcon } from '../ui/Icon'
import { ReportHistory } from './ReportHistory'
import { root, change } from './tasks'
import './analysis.css'

type Credential = { name: string; secret: string }

function AnalystKey({ name, secret, onDone }: Credential & { onDone: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState('')

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(secret)
      setMessage('密钥已复制')
    } catch {
      input.current?.focus()
      input.current?.select()
      setMessage('已选中密钥，请手动复制')
    }
  }

  return (
    <div className='alert-editor'>
      <label>
        「{name}」的分析师密钥，仅显示一次
        <input ref={input} readOnly value={secret} onFocus={e => e.currentTarget.select()} />
      </label>
      <p>
        在外部任务的运行环境中，把密钥保存为 <code>ASHBOARD_ANALYST_KEY</code>，把看板地址设为 <code>ASHBOARD_URL</code>
        。请勿把密钥写进提示词。
      </p>
      <div className='alert-actions'>
        <small role='status'>{message}</small>
        <button onClick={copyKey}>复制密钥</button>
        <button className='alert-save' onClick={onDone}>
          已保存密钥
        </button>
      </div>
    </div>
  )
}

function selectName(field: HTMLInputElement | null) {
  field?.focus()
  field?.select()
}

export function Analysts({ onClose }: { onClose: () => void }) {
  const { data, retry } = useJson<AnalystList>(root + '/analysts')
  const [history, showHistory] = useState(false)
  const [editor, edit] = useState<Analyst | 'add'>()
  const keyField = useRef<HTMLInputElement>(null)
  const [keyInput, setKeyInput] = useState('')
  const [credential, setCredential] = useState<Credential>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const admin = keyInput.trim()
  const renaming = editor === 'add' ? undefined : editor

  function changeEditor(next?: Analyst | 'add') {
    setError('')
    edit(next)
  }

  function requireKey() {
    if (admin) return true
    setError('请先填写管理密钥')
    keyField.current?.focus()
    return false
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!requireKey()) return
    const form = new FormData(event.currentTarget)
    const name = String(form.get('name')).trim()
    if (renaming) {
      await update(() => change('/analysts/' + renaming.id, 'PATCH', { name }, admin))
      return
    }
    const webhook = form.get('webhook')
    await update(async () => {
      const { secret } = await change<{ secret: string }>('/analysts', 'POST', { name, webhook }, admin)
      setCredential({ name, secret })
    })
  }

  async function update(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
      edit(undefined)
      retry()
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  function content() {
    if (credential) return <AnalystKey {...credential} onDone={() => setCredential(undefined)} />
    if (data === undefined) return <p>{copy.loading}</p>
    if (data === null) return <button onClick={retry}>无法读取分析师，点击重试</button>
    if (!data.enabled)
      return (
        <div className='alert-editor'>
          <strong>看板尚未启用外部分析</strong>
          <p>请在看板服务端设置以下环境变量并重启。</p>
          <p>
            <code>ASHBOARD_ANALYSIS_ADMIN</code> 用于设置管理密钥。
          </p>
          <p>
            <code>ASHBOARD_ANALYSIS_ORIGINS</code> 允许的 Webhook 来源，例如 https://hooks.example.org。多个来源用英文逗号分隔。
          </p>
        </div>
      )

    const adding = editor === 'add' || !data.analysts.length
    return (
      <>
        <label>
          管理密钥
          <input
            ref={keyField}
            type='password'
            autoComplete='off'
            value={keyInput}
            placeholder='添加、重命名或移除分析师时填写'
            onChange={e => {
              setKeyInput(e.target.value)
              setError('')
            }}
          />
        </label>
        {error && <p role='alert'>{error}</p>}
        {data.analysts.length > 0 && (
          <section>
            <div className='analyst-heading'>
              <strong>已添加的分析师</strong>
              <small>{data.analysts.length} 位</small>
              {!editor && (
                <button className='alert-save' disabled={busy} onClick={() => changeEditor('add')}>
                  添加分析师
                </button>
              )}
            </div>
            <ul className='analyst-list' aria-label='已添加的分析师'>
              {data.analysts.map(a => (
                <li key={a.id}>
                  <strong>{a.name}</strong>
                  <button disabled={busy} aria-label={'重命名' + a.name} onClick={() => changeEditor(a)}>
                    重命名
                  </button>
                  {admin ? (
                    <ConfirmButton
                      label={'移除' + a.name}
                      question={'移除「' + a.name + '」？'}
                      note='分析师密钥将失效，已有报告和行情快照会保留。'
                      confirm='移除'
                      onConfirm={() => void update(() => change('/analysts/' + a.id, 'DELETE', undefined, admin))}
                    >
                      移除
                    </ConfirmButton>
                  ) : (
                    <button aria-label={'移除' + a.name} onClick={requireKey}>
                      移除
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        {(adding || renaming) && (
          <form key={renaming?.id ?? 'add'} className='alert-editor' onSubmit={save}>
            <label>
              {renaming ? '重命名「' + renaming.name + '」' : '分析师名称'}
              <input
                ref={editor ? selectName : undefined}
                name='name'
                defaultValue={renaming?.name}
                required
                maxLength={24}
                pattern='.*\S.*'
                placeholder='量价趋势分析'
              />
            </label>
            {adding && (
              <label>
                Webhook 地址
                <input type='url' name='webhook' required maxLength={2048} autoComplete='off' spellCheck={false} placeholder='https://…' />
              </label>
            )}
            <div className='alert-actions'>
              {editor && (
                <button type='button' disabled={busy} onClick={() => changeEditor()}>
                  {copy.cancel}
                </button>
              )}
              <button className='alert-save' disabled={busy}>
                {adding ? '添加分析师' : '保存名称'}
              </button>
            </div>
          </form>
        )}
      </>
    )
  }

  const controls = (
    <button
      className='alert-history-trigger'
      title={dialogs.reports}
      aria-label={dialogs.reports}
      aria-haspopup='dialog'
      onClick={() => showHistory(true)}
    >
      <HistoryIcon />
    </button>
  )
  return createPortal(
    <SettingsDialog title={dialogs.analysts} onClose={onClose} controls={controls}>
      {history && <ReportHistory onClose={() => showHistory(false)} />}
      <div className='analyst-settings'>
        {content()}
        <p className='analyst-note'>每位分析师对应一个 Webhook，模型和分析方法由外部任务管理。同一看板的设备共享分析师和报告。</p>
      </div>
    </SettingsDialog>,
    document.body,
  )
}
