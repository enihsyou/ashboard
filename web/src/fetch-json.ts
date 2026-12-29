import { fetchApi, recordResponseBody } from './telemetry.ts'

const decoder = new TextDecoder()

export function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  return fetchParsed<T>(url, signal, buffer => JSON.parse(decoder.decode(buffer)))
}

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
