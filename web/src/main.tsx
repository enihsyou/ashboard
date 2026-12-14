import { createRoot } from 'react-dom/client'
import { App } from './app'
import './styles/theme.css'
import './styles/dropdowns.css'
import './styles/layout.css'
import './styles/panels.css'

// Scroll events do not bubble. Each scroll container fades independently.
const fades = new WeakMap<Element, Animation>()
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
document.addEventListener('scroll', ({ target }) => {
  const element = target === document ? document.documentElement : target
  if (!(element instanceof Element)) return
  let fade = fades.get(element)
  if (!fade || fade.playState === 'finished') {
    fade = element.animate(
      [{ '--scroll-color': 'var(--scroll-thumb)' }, { '--scroll-color': 'transparent' }],
      { delay: 1000, duration: reducedMotion.matches ? 0 : 200, fill: 'backwards' },
    )
    fades.set(element, fade)
  } else {
    fade.currentTime = 0
  }
}, true)

createRoot(document.getElementById('root')!).render(<App />)
