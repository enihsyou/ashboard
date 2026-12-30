export function pageActivity() {
  return {
    hidden: document.hidden,
    focused: document.hasFocus(),
    pip: Boolean(document.pictureInPictureElement || window.documentPictureInPicture?.window),
    suspended: document.hidden,
  }
}

/** 立即报告并持续观察页面状态。画中画期间还会探测主页面是否停帧，调用返回的函数停止观察。 */
export function observePageActivity(change: (state: ReturnType<typeof pageActivity>) => void) {
  let timer: number
  let frame: number
  let stalled = false

  function update(event?: Event) {
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    const state = pageActivity()
    // During pagehide Chromium may still expose the closing window.
    if (event?.type === 'pagehide') state.pip = !!document.pictureInPictureElement
    if (!state.pip || state.hidden || event?.type === 'focus') stalled = false
    state.suspended ||= stalled
    change(state)

    // A PiP video can keep timers running while the page receives no animation frames.
    if (!state.pip || state.hidden) return
    // iPhone Safari can keep both visibility and animation frames active in another app.
    if (!state.focused && /iPhone/.test(navigator.userAgent)) {
      timer = window.setTimeout(() => {
        const current = pageActivity()
        if (current.pip && !current.focused) change({ ...current, suspended: true })
      }, 1500)
      return
    }

    function probe() {
      frame = requestAnimationFrame(() => {
        clearTimeout(timer)
        if (stalled) {
          stalled = false
          change(pageActivity())
        }
        timer = window.setTimeout(probe, 2000)
      })
      timer = window.setTimeout(() => {
        stalled = true
        change({ ...pageActivity(), suspended: true })
      }, 1500)
    }
    probe()
  }

  const controller = new AbortController()
  const options = { signal: controller.signal, capture: true }
  document.addEventListener('visibilitychange', update, options)
  document.addEventListener('enterpictureinpicture', update, options)
  document.addEventListener('leavepictureinpicture', update, options)
  function watchWindow() {
    window.documentPictureInPicture?.window?.addEventListener('pagehide', update, { ...options, once: true })
    update()
  }
  window.documentPictureInPicture?.addEventListener('enter', watchWindow, options)
  window.addEventListener('focus', update, { signal: controller.signal })
  window.addEventListener('blur', update, { signal: controller.signal })
  watchWindow()
  return () => {
    controller.abort()
    clearTimeout(timer)
    cancelAnimationFrame(frame)
  }
}
