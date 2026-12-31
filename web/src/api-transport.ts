/** 看板使用的事件流接口，模拟市场也通过相同的 HTTP 和事件入口供数。 */
export type ApiStream = EventTarget & Pick<EventSource, 'close' | 'onmessage' | 'onerror'>

export interface ApiTransport {
  fetch(url: string, options?: RequestInit): Promise<Response>
  stream(url: string): ApiStream
}

export const network: ApiTransport = {
  fetch: (url, options) => fetch(url, options),
  stream: url => new EventSource(url),
}

export let transport = network

/** 在挂载看板前接入当前页面的数据源。 */
export function setTransport(source: ApiTransport) {
  transport = source
}
