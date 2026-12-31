/** 启动时确定数据来源，切换环境时重新加载，释放原页面的订阅和缓存。 */
export const simulationMode = new URLSearchParams(globalThis.location?.search).get('simulate') === '1'

export function enterSimulation() {
  const url = new URL(location.href)
  url.searchParams.set('simulate', '1')
  location.replace(url)
}

export function exitSimulation() {
  const url = new URL(location.href)
  url.searchParams.delete('simulate')
  location.replace(url)
}
