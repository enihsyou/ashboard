export function pageActivity() {
  return {
    hidden: document.hidden,
    focused: document.hasFocus(),
    pip: !!document.pictureInPictureElement,
    suspended: document.hidden,
  }
}

export function observePageActivity(change: (state: ReturnType<typeof pageActivity>) => void) {
  let timer: number
  let frame: number
  let stalled = false

  function update(event?: Event) {
    clearTimeout(timer)
    cancelAnimationFrame(frame)
    const state = pageActivity()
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
  window.addEventListener('focus', update, { signal: controller.signal })
  window.addEventListener('blur', update, { signal: controller.signal })
  update()
  return () => {
    controller.abort()
    clearTimeout(timer)
    cancelAnimationFrame(frame)
  }
}
