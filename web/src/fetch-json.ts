export async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`GET ${url}: ${response.status}`)
  const data: T = await response.json()
  signal?.throwIfAborted()
  return data
}
