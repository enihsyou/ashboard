import { useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { dialogs, copy } from '../copy'
import type { AnalystList } from '../contract'
import { useJson } from '../use-json'
import { SettingsDialog } from '../ui/SettingsDialog'
import { ConfirmButton } from '../ui/ConfirmButton'
import { root, change } from './tasks'
import './analysis.css'

export function Analysts({ onClose }: { onClose: () => void }) {
  const { data, retry } = useJson<AnalystList>(root + '/analysts')
  const [admin, setAdmin] = useState('')
  const [secret, setSecret] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const body = Object.fromEntries(new FormData(form))
    await update(async () => {
      const result = await change<{ secret: string }>('/analysts', 'POST', body, admin)
      setSecret(result.secret)
      form.reset()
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

  return createPortal(
    <SettingsDialog title={dialogs.analysts} onClose={onClose}>
      <div className='analyst-settings'>
        <p>每位分析师对应一个 Webhook。请在外部任务中设置分析方法和模型，使用任务编号领取行情并提交报告。</p>
        {data === undefined && <p>{copy.loading}</p>}
        {data === null && <button onClick={retry}>无法读取分析师，点击重试</button>}
        {data && !data.enabled && <p>尚未启用。请在服务端设置 ASHBOARD_ANALYSIS_ADMIN 和 ASHBOARD_ANALYSIS_ORIGINS 后重启。</p>}
        {data?.analysts.map(a => (
          <div className='alert-rule' key={a.id}>
            <strong>{a.name}</strong>
            {admin && (
              <ConfirmButton
                question={'移除「' + a.name + '」？已有报告会保留。'}
                confirm='移除'
                onConfirm={() => void update(() => change('/analysts/' + a.id, 'DELETE', undefined, admin))}
              >
                移除
              </ConfirmButton>
            )}
          </div>
        ))}
        {secret && (
          <div className='analyst-secret'>
            <label>
              分析师密钥 · 只显示这一次
              <input readOnly value={secret} onFocus={e => e.currentTarget.select()} />
            </label>
            <p>请保存到外部执行环境的 ASHBOARD_ANALYST_KEY，勿写入提示词。</p>
            <button onClick={() => setSecret('')}>已保存密钥</button>
          </div>
        )}
        {data?.enabled && !secret && (
          <>
            <label>
              管理密钥
              <input type='password' autoComplete='off' value={admin} onChange={e => setAdmin(e.target.value)} />
            </label>
            <form onSubmit={save}>
              <label>
                分析师名称
                <input name='name' required maxLength={24} placeholder='量价趋势分析' />
              </label>
              <label>
                Webhook 地址
                <input type='url' name='webhook' required autoComplete='off' spellCheck={false} placeholder='https://…' />
              </label>
              <button disabled={!admin || busy}>添加分析师</button>
            </form>
          </>
        )}
        {error && <p role='alert'>{error}</p>}
        <a href='/?demo=analysis' target='_blank' rel='noreferrer'>
          查看中国联通演示 ↗
        </a>
      </div>
    </SettingsDialog>,
    document.body,
  )
}
