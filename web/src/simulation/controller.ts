import { useSyncExternalStore } from 'react'
import type { SimulationController } from './session'

export type { SimulationController } from './session'
let session: SimulationController | undefined

/** 模拟器只在启动时加载。正式页面不创建市场或定时器。 */
export function installSimulation(controller: SimulationController) {
  session = controller
}

const idle = () => () => {}
const version = () => session?.version

/** 控制面板和时钟共享同一个模拟会话。 */
export function useSimulation() {
  useSyncExternalStore(session?.subscribe ?? idle, version, version)
  return session
}
