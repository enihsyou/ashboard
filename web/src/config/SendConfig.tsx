import { useEffect, useState } from 'react'
import { fetchApi } from '../telemetry'
import { fetchJson } from '../fetch-json'
import { copy } from '../copy'
import { operationLabels } from './config-labels'
import { credentialStore } from './config-socket'

function senderToken(key: string) {
  return credentialStore('ashboard:sender:' + key)
}

export function SendConfig({ text, ownId }: { text: string; ownId: string }) {
  const [screens, setScreens] = useState<Record<string, string>>({})
  const [target, setTarget] = useState('')
  const [code, setCode] = useState('')
  const [pairing, setPairing] = useState(false)
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState('')
  const [tokens, setTokens] = useState<Record<string, string>>({})
  const token = tokens[target]

  useEffect(() => {
    const controller = new AbortController()
    fetchJson<Record<string, string>>('/api/config/screens', controller.signal)
      .then(devices => {
        delete devices[ownId]
        setScreens(devices)
        setTokens(Object.fromEntries(Object.keys(devices).map(key => [key, senderToken(key).read()])))
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult('无法获取在线大屏')
      })
    return () => controller.abort()
  }, [ownId])

  function select(key: string) {
    setTarget(key)
    setPairing(false)
    setCode('')
    setResult('')
  }

  const action = !target || token ? 'send' : pairing ? 'pair' : 'request'
  const needsCode = !target || pairing
  async function submit() {
    setSending(true)
    setResult('')
    try {
      const path = target ? '/screens/' + target + '/' + action : '/send'
      const body = action === 'request' ? {} : action === 'pair' ? { code } : target ? { token, config: text } : { code, config: text }
      const response = await fetchApi('/api/config' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        if (response.status === 403 && token) {
          senderToken(target).remove()
          setTokens({ ...tokens, [target]: '' })
        }
        setResult(response.status === 422 ? '请检查接收码或分批发送' : (await response.json()).detail)
      } else if (action === 'request') {
        setPairing(true)
      } else if (action === 'pair') {
        const paired = await response.json()
        senderToken(target).write(paired)
        setTokens({ ...tokens, [target]: paired })
        setPairing(false)
        setCode('')
        setResult(copy.paired)
      } else {
        setCode('')
        setResult('配置已发送')
      }
    } catch {
      setResult('连接失败，请检查网络')
    } finally {
      setSending(false)
    }
  }

  const devices = Object.entries(screens)
  const hint =
    result ||
    (pairing
      ? '输入大屏上的配对码'
      : !target
        ? `在对方设备上打开「${operationLabels.receive}」`
        : token
          ? '已配对，可直接发送'
          : '首次发送需先配对')

  return (
    <form
      onSubmit={event => {
        event.preventDefault()
        void submit()
      }}
    >
      {devices.length > 0 && (
        <div className='config-targets' role='group' aria-label='发送目标'>
          <button type='button' aria-pressed={!target} disabled={sending} onClick={() => select('')}>
            接收码
          </button>
          {devices.map(([key, name]) => (
            <button key={key} type='button' aria-pressed={target === key} disabled={sending} onClick={() => select(key)}>
              {name}
              {tokens[key] && <small>已配对</small>}
            </button>
          ))}
        </div>
      )}
      <div className='alert-actions config-actions'>
        <small role='status'>{hint}</small>
        {needsCode && (
          <input
            className='config-code'
            aria-label={pairing ? '配对码' : '接收码'}
            placeholder={pairing ? '6 位配对码' : '6 位接收码'}
            inputMode='numeric'
            autoComplete='off'
            maxLength={6}
            required
            pattern='[0-9]{6}'
            value={code}
            disabled={sending}
            onChange={event => {
              setCode(event.target.value.replace(/\D/g, ''))
              setResult('')
            }}
          />
        )}
        {pairing && (
          <button type='button' disabled={sending} onClick={() => select(target)}>
            返回
          </button>
        )}
        <button className='alert-save' disabled={sending || (action === 'send' && !text) || (needsCode && code.length !== 6)}>
          {action === 'request' ? '请求配对' : pairing ? '确认配对' : '发送配置'}
        </button>
      </div>
    </form>
  )
}
