import { classic, TextMorph } from 'torph'
import type { KindSpec, MotionContext, SpringParams, TorphPlugin } from 'torph'

export const marketSpring: SpringParams = {
  stiffness: 320,
  damping: 28,
  mass: 1,
}

export const marketStagger = 18
export const marketMaxStaggerRank = 5
export const enterOpacityRatio = 0.28
export const exitOpacityRatio = 0.45

const springPrecision = 0.001
const springSettleWindow = 0.1
const springMaxSeconds = 10
const springStepSeconds = 0.001

type RollDirection = 'up' | 'down'

type DigitChange = { index: number; before: string; delay: number }

/** 按经过的毫秒数计算弹簧进度，欠阻尼时可能超过 1。 */
export function evaluateSpring(elapsedMs: number, params: SpringParams = marketSpring): number {
  if (elapsedMs <= 0) return 0
  const stiffness = params.stiffness ?? 100
  const damping = params.damping ?? 10
  const mass = params.mass ?? 1
  const t = elapsedMs / 1000
  const omega0 = Math.sqrt(stiffness / mass)
  const zeta = damping / (2 * Math.sqrt(stiffness * mass))
  if (zeta < 1) {
    const omegaD = omega0 * Math.sqrt(1 - zeta * zeta)
    return 1 - Math.exp(-zeta * omega0 * t) * (Math.cos(omegaD * t) + ((zeta * omega0) / omegaD) * Math.sin(omegaD * t))
  }
  if (Math.abs(zeta - 1) < 1e-6) {
    return 1 - Math.exp(-omega0 * t) * (1 + omega0 * t)
  }
  const root = Math.sqrt(zeta * zeta - 1)
  const r1 = -omega0 * (zeta + root)
  const r2 = -omega0 * (zeta - root)
  const c2 = -r1 / (r2 - r1)
  return 1 - (1 - c2) * Math.exp(r1 * t) - c2 * Math.exp(r2 * t)
}

/** 估算弹簧进入稳定区间的时间，返回毫秒数，最多计算 10 秒。 */
export function springDuration(params: SpringParams = marketSpring): number {
  const precision = params.precision ?? springPrecision
  let settled = 0
  for (let seconds = 0; seconds < springMaxSeconds; seconds += springStepSeconds) {
    if (Math.abs(evaluateSpring(seconds * 1000, params) - 1) > precision) {
      settled = 0
    } else {
      settled += springStepSeconds
      if (settled > springSettleWindow) {
        return Math.ceil((seconds - settled + springStepSeconds) * 1000)
      }
    }
  }
  return springMaxSeconds * 1000
}

export const marketRollDuration = springDuration(marketSpring)

export function sampleDigitRoll(elapsedMs: number, delayMs: number, duration = marketRollDuration, params: SpringParams = marketSpring) {
  const local = elapsedMs - delayMs
  if (local <= 0) return { progress: 0, enterAlpha: 0, exitAlpha: 1 }
  if (local >= duration) return { progress: 1, enterAlpha: 1, exitAlpha: 0 }
  return {
    progress: evaluateSpring(local, params),
    enterAlpha: Math.min(1, local / (duration * enterOpacityRatio)),
    exitAlpha: Math.max(0, 1 - local / (duration * exitOpacityRatio)),
  }
}

/** 为画中画画布找出变化的数字及滚动延迟。按末位对齐，新增高位不会错移原有数位。 */
export function marketDigitChanges(previous: string, displayed: string, staggerMs = marketStagger): DigitChange[] {
  const old = previous.replace(/\D/g, '')
  const digits = displayed.replace(/\D/g, '')
  const changes: DigitChange[] = []
  for (let index = digits.length - 1; index >= 0; index--) {
    const before = old.at(index - digits.length) ?? ''
    if (before !== digits[index]) {
      const rankFromRight = changes.length
      const delay = staggerMs > 0 ? Math.min(rankFromRight, marketMaxStaggerRank) * staggerMs : 0
      changes.push({ index, before, delay })
    }
  }
  return changes
}

function cancelAnimations(element: HTMLElement) {
  for (const animation of element.getAnimations()) animation.cancel()
}

function staggerDelay(index: number, count: number, staggerMs: number) {
  if (staggerMs <= 0) return 0
  const rankFromRight = Math.max(0, Math.max(1, count) - 1 - index)
  return Math.min(rankFromRight, marketMaxStaggerRank) * staggerMs
}

export function createMarketNumberPlugin({
  getDirection,
  staggerMs = marketStagger,
}: {
  getDirection: () => RollDirection | null
  staggerMs?: number
}): TorphPlugin<RollDirection | null> {
  const base = classic()

  const persist = (box: HTMLElement, ctx: MotionContext<RollDirection | null>) => {
    const tx = ctx.delta.x + (ctx.from?.tx ?? 0)
    const ty = ctx.delta.y + (ctx.from?.ty ?? 0)
    cancelAnimations(box)
    if (tx === 0 && ty === 0) return []
    return [
      box.animate([{ transform: `translate(${tx}px, ${ty}px)` }, { transform: 'none' }], {
        duration: ctx.duration,
        easing: ctx.ease,
        fill: 'backwards',
      }),
    ]
  }

  const enter = (box: HTMLElement, ctx: MotionContext<RollDirection | null>) => {
    const animations = persist(box, ctx)
    const { mover } = ctx
    cancelAnimations(mover)
    const direction = ctx.state ?? 'down'
    const clear = ctx.line.clear
    // 涨从下顶入，跌从上压入；顺带接住中途被打断时的残留位移。
    const startY = (direction === 'up' ? clear : -clear) + (ctx.moverFrom?.ty ?? 0)
    const delay = staggerDelay(ctx.index, ctx.arriving, staggerMs)

    animations.push(
      mover.animate([{ transform: `translate(0px, ${startY}px)` }, { transform: 'translate(0px, 0px)' }], {
        duration: ctx.duration,
        delay,
        easing: ctx.ease,
        fill: 'backwards',
      }),
    )
    const startOpacity = ctx.moverFrom && ctx.moverFrom.opacity < 1 ? ctx.moverFrom.opacity : 0
    animations.push(
      mover.animate([{ opacity: startOpacity }, { opacity: 1 }], {
        duration: ctx.duration * enterOpacityRatio,
        delay,
        easing: 'linear',
        fill: 'backwards',
      }),
    )
    return animations
  }

  const exit = (box: HTMLElement, ctx: MotionContext<RollDirection | null>) => {
    const direction = ctx.state ?? 'down'
    const endY = direction === 'up' ? -ctx.line.clear : ctx.line.clear
    const delay = staggerDelay(ctx.index, ctx.leaving, staggerMs)
    return [
      box.animate(
        { transform: `translate(${ctx.delta.x}px, ${ctx.delta.y}px)`, offset: 1 },
        { duration: ctx.duration, easing: ctx.ease, fill: 'both' },
      ),
      ctx.mover.animate(
        { transform: `translate(0px, ${endY}px)`, offset: 1 },
        { duration: ctx.duration, delay, easing: ctx.ease, fill: 'both' },
      ),
      ctx.mover.animate({ opacity: 0, offset: 1 }, { duration: ctx.duration * exitOpacityRatio, delay, easing: 'linear', fill: 'both' }),
    ]
  }

  const slotKind: KindSpec<RollDirection | null> = {
    slot: true,
    ink: '0123456789+-.%万亿',
    enter,
    persist,
    exit,
  }

  return {
    ...base,
    name: 'market-numbers',
    key: `market-${staggerMs}`,
    // 不启用 groups 整段缩散，避免 9992.40亿 -> 1.00万亿 这类 6+ 字符切换退化成缩放淡出。
    runs: undefined,
    claim: word => /\d/.test(word),
    read: getDirection,
    idle: null,
    kinds: {
      ...base.kinds,
      digit: slotKind,
      symbol: slotKind,
    },
  }
}

interface MorphDriver {
  update(text: string): void
  destroy(): void
}

type MorphFactory = (element: HTMLElement, plugin: TorphPlugin<RollDirection | null>) => MorphDriver

function defaultMorphFactory(element: HTMLElement, plugin: TorphPlugin<RollDirection | null>): MorphDriver {
  return new TextMorph({
    element,
    locale: 'zh-CN',
    ease: marketSpring,
    respectReducedMotion: true,
    plugins: [plugin],
  })
}

/** 为单个数字元素维护滚动动画。按原始值决定方向，显示文本未变时跳过滚动，卸载时调用 destroy。 */
export function createNumberRoll(factory: MorphFactory = defaultMorphFactory) {
  let host: HTMLElement | null = null
  let morph: MorphDriver | null = null
  let previous: { value: number; displayed: string } | null = null
  let nextDirection: RollDirection | null = null
  const plugin = createMarketNumberPlugin({ getDirection: () => nextDirection })

  function reset(layer: HTMLElement, displayed: string) {
    morph?.destroy()
    host = layer
    morph = factory(layer, plugin)
    morph.update(displayed)
  }

  function update(layer: HTMLElement, value: number | null | undefined, displayed: string) {
    const last = previous
    previous = value == null ? null : { value, displayed }

    if (host !== layer || !morph) {
      nextDirection = null
      reset(layer, displayed)
      return
    }

    if (last && value != null && last.displayed === displayed) return

    if (!last || value == null || value === last.value) {
      nextDirection = null
      reset(layer, displayed)
      return
    }

    nextDirection = value > last.value ? 'up' : 'down'
    morph.update(displayed)
  }

  function destroy() {
    morph?.destroy()
    morph = null
    host = null
    previous = null
    nextDirection = null
  }

  return { update, destroy }
}
