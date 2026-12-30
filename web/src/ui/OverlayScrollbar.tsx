import '../styles/overlay-scrollbar.css'

// Reference: https://kingsora.github.io/OverlayScrollbars/
function attach(track: HTMLElement | null) {
  if (!track) return
  const viewport = track.parentElement!
  const thumb = track.firstElementChild as HTMLElement
  let ratio = 0
  let timer: number
  let startY = 0
  let startScroll = 0

  function update() {
    const { clientHeight: height, scrollHeight, scrollTop } = viewport
    const range = scrollHeight - height
    thumb.hidden = range <= 0 || height <= 24
    if (thumb.hidden) return
    const size = Math.max(24, (height * height) / scrollHeight)
    ratio = (height - size) / range
    thumb.style.height = `${size}px`
    thumb.style.transform = `translateY(${(Math.min(range, Math.max(0, scrollTop)) - range) * ratio}px)`
  }

  const scroll = () => {
    update()
    track.classList.add('scrolling')
    clearTimeout(timer)
    timer = window.setTimeout(() => track.classList.remove('scrolling'), 1000)
  }

  thumb.onpointerdown = event => {
    if (event.button !== 0 || !ratio) return
    event.preventDefault()
    thumb.setPointerCapture(event.pointerId)
    startY = event.clientY
    startScroll = viewport.scrollTop
  }
  thumb.onpointermove = event => {
    if (thumb.hasPointerCapture(event.pointerId) && ratio) {
      viewport.scrollTop = startScroll + (event.clientY - startY) / ratio
    }
  }

  // 展开统计或追加异动时，容器本身可能已经达到最大高度。
  const resize = new ResizeObserver(update)
  resize.observe(viewport)
  for (const child of Array.from(viewport.children)) {
    if (child !== track) resize.observe(child)
  }
  const changes = new MutationObserver(records => {
    for (const record of records) {
      record.removedNodes.forEach(node => {
        if (node instanceof Element) resize.unobserve(node)
      })
      record.addedNodes.forEach(node => {
        if (node instanceof Element) resize.observe(node)
      })
    }
    update()
  })
  changes.observe(viewport, { childList: true })
  track.style.marginRight = '-' + getComputedStyle(viewport).paddingRight
  viewport.addEventListener('scroll', scroll)
  return () => {
    viewport.removeEventListener('scroll', scroll)
    resize.disconnect()
    changes.disconnect()
    clearTimeout(timer)
  }
}

/** 放在滚动容器的最后，零高度的 sticky 轨道不占用列表空间。 */
export function OverlayScrollbar({ list = false }: { list?: boolean }) {
  const Track = list ? 'li' : 'span'
  return (
    <Track className='overlay-scrollbar' aria-hidden='true' ref={attach}>
      <span />
    </Track>
  )
}
