export type TextSize = { width: number; height: number }
export type TextSamples<K extends string> = Record<K, { texts: readonly string[]; className?: string }>
export type TextSizes<K extends string> = Partial<Record<K, TextSize>>

export function sampleSize(samples: readonly TextSize[]) {
  const width = Math.max(0, ...samples.map(sample => sample.width))
  const height = Math.max(0, ...samples.map(sample => sample.height))
  if (width > 0 && height > 0) return { width: Math.ceil(width), height: Math.ceil(height) }
}

// The real plot supplies the font, including ancestor selectors and OpenType features.
// Observe the text itself so switches between already-loaded fonts also update the layout.
export function observeSvgText<K extends string>(host: HTMLElement, observer: ResizeObserver, samples: TextSamples<K>) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('aria-hidden', 'true')
  svg.style.cssText = 'position:fixed;inset:0;width:1px;height:1px;overflow:hidden;visibility:hidden;pointer-events:none'
  const groups = (Object.keys(samples) as K[]).map(key => {
    const { texts, className } = samples[key]
    const nodes = texts.map(text => {
      const node = document.createElementNS(ns, 'text')
      if (className) node.setAttribute('class', className)
      node.textContent = text
      svg.append(node)
      observer.observe(node)
      return node
    })
    return { key, nodes }
  })
  host.append(svg)

  function measure() {
    const sizes: TextSizes<K> = {}
    for (const { key, nodes } of groups) {
      sizes[key] = sampleSize(nodes.map(node => ({ width: node.getComputedTextLength(), height: node.getBBox().height })))
    }
    return sizes
  }
  return { measure, remove: () => svg.remove() }
}
