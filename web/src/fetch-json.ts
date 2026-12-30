import { fetchApi, recordResponseBody } from './telemetry.ts'

const decoder = new TextDecoder()

/** 请求并解析 JSON，非成功状态会抛错。类型参数不做运行时校验。 */
export function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  return fetchParsed<T>(url, signal, buffer => JSON.parse(decoder.decode(buffer)))
}

/** 自定义响应体解析并统计读取和解析耗时。解析器可以把缓冲区转交给 Worker。 */
export async function fetchParsed<T>(
  url: string,
  signal: AbortSignal | undefined,
  parse: (buffer: ArrayBuffer, headers: Headers) => T | Promise<T>,
): Promise<T> {
  const response = await fetchApi(url, { signal })
  if (!response.ok) throw new Error(`GET ${url}: ${response.status}`)
  const start = performance.now()
  const buffer = await response.arrayBuffer()
  const ready = performance.now()
  signal?.throwIfAborted()
  // The profile worker takes ownership of the buffer and detaches it.
  const bytes = buffer.byteLength
  const data = await parse(buffer, response.headers)
  signal?.throwIfAborted()
  recordResponseBody(url, bytes, ready - start, performance.now() - ready)
  return data
}
