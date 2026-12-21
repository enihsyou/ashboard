export const alertHistoryKey = 'ashboard:alert-history:v1'
export const intradayHistoryKey = 'ashboard:intraday-anomalies'

export function datedHistoryKeys(prefix: string) {
  const keys: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (key?.startsWith(prefix + ':')) keys.push(key)
  }
  return keys
}
