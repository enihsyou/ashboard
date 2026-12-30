import { createStore } from '../storage.ts'

export function credentialStore(key: string) {
  return createStore<string>({
    key,
    version: 1,
    fallback: '',
    validate: (value): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value),
  })
}

const reconnectMs = 3000

type Connection = { mode: 'temporary' } | { mode: 'trusted'; secret: string; name: string }
type ConfigEvent =
  | { event: 'code' | 'registered' | 'pairing' | 'paired' | 'config'; data: string }
  | { event: 'expired' | 'disconnected' | 'rejected' }

/** 接收跨设备配置，断线后自动重连。临时连接在收件或过期时关闭，调用返回的函数可停止重连。 */
export function configEvents(request: Connection, receive: (message: ConfigEvent) => void) {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  let socket: WebSocket
  let retry: ReturnType<typeof setTimeout> | undefined

  function close() {
    clearTimeout(retry)
    socket.onopen = socket.onmessage = socket.onclose = null
    socket.close()
  }

  function connect() {
    socket = new WebSocket(protocol + '//' + location.host + '/api/config/ws')
    socket.onopen = () => socket.send(JSON.stringify(request))
    socket.onmessage = ({ data }) => {
      const message: ConfigEvent = JSON.parse(data)
      if (request.mode === 'temporary' && (message.event === 'config' || message.event === 'expired')) close()
      receive(message)
    }
    socket.onclose = ({ code }) => {
      if (code === 1008) return receive({ event: 'rejected' })
      retry = setTimeout(connect, reconnectMs)
      receive({ event: 'disconnected' })
    }
  }

  connect()
  return close
}
