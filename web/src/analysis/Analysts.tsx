import { useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { dialogs, copy } from '../copy'
import type { AnalystList } from '../contract'
import { useJson } from '../use-json'
import { SettingsDialog } from '../ui/SettingsDialog'
import { ConfirmButton } from '../ui/ConfirmButton'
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

export function Analysts({ onClose }: { onClose: () => void }) {
  const { data, retry } = useJson<AnalystList>(root + '/analysts')
  const [admin, setAdmin] = useState('')
  const [credential, setCredential] = useState<Credential>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const name = String(form.get('name')).trim()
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
            <code>ASHBOARD_ANALYSIS_ADMIN</code> 用于添加和移除分析师的管理密钥。
          </p>
          <p>
            <code>ASHBOARD_ANALYSIS_ORIGINS</code> 允许的 Webhook 来源，例如 https://hooks.example.org。多个来源用英文逗号分隔。
          </p>
        </div>
      )

    return (
      <>
        <label>
          管理密钥
          <input
            type='password'
            autoComplete='off'
            value={admin}
            placeholder='添加或移除分析师时填写'
            onChange={e => setAdmin(e.target.value)}
          />
        </label>
        {data.analysts.length > 0 && (
          <div>
            {data.analysts.map(a => (
              <div className='alert-rule' key={a.id}>
                <strong>{a.name}</strong>
                {admin && (
                  <ConfirmButton
                    label={'移除' + a.name}
                    question={'移除「' + a.name + '」？已有报告会保留。'}
                    confirm='移除'
                    onConfirm={() => void update(() => change('/analysts/' + a.id, 'DELETE', undefined, admin))}
                  >
                    移除
                  </ConfirmButton>
                )}
              </div>
            ))}
          </div>
        )}
        <form className='alert-editor' onSubmit={save}>
          <label>
            分析师名称
            <input name='name' required maxLength={24} pattern='.*\S.*' placeholder='量价趋势分析' />
          </label>
          <label>
            Webhook 地址
            <input type='url' name='webhook' required maxLength={2048} autoComplete='off' spellCheck={false} placeholder='https://…' />
          </label>
          <button className='alert-save' disabled={!admin || busy}>
            添加分析师
          </button>
        </form>
        {error && <p role='alert'>{error}</p>}
      </>
    )
  }

  return createPortal(
    <SettingsDialog title={dialogs.analysts} onClose={onClose}>
      <div className='analyst-settings'>
        <p>每位分析师对应一个 Webhook。模型、提示词和分析方法由外部任务管理。同一看板的设备共享分析师和报告。</p>
        {content()}
      </div>
    </SettingsDialog>,
    document.body,
  )
}
