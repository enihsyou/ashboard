import type { PipMode } from './pip-pages.ts'
import { pipSize, type PipRenderer, type PipLayout, type PipScheme } from './pip-frame.ts'

export function pipModes() {
  return {
    document: !!window.documentPictureInPicture,
    video: !!document.pictureInPictureEnabled && !!HTMLCanvasElement.prototype.captureStream,
  }
}

export function pipMode(modes: ReturnType<typeof pipModes>, preferred: PipMode = 'document') {
  if (modes[preferred]) return preferred
  if (modes.document) return 'document'
  if (modes.video) return 'video'
  return undefined
}

/** 在用户手势内打开文档画中画，复制主页面样式。窗口退出时先释放渲染器，再通知调用方。 */
export async function openPipWindow(
  layout: PipLayout,
  scheme: PipScheme,
  mount: (popup: Window) => { render: PipRenderer; dispose: () => void },
  leave: (host: Window) => void,
) {
  const { width, height } = pipSize(layout)
  const popup = await window.documentPictureInPicture.requestWindow({ width, height })
  const doc = popup.document
  doc.documentElement.lang = document.documentElement.lang
  doc.documentElement.dataset.theme = scheme
  doc.title = document.title
  // Vite injects styles in development and links built CSS in production. Cloning
  // links also loads the cross-origin MiSans sheet without reading its cssRules.
  for (const sheet of document.querySelectorAll('style, link[rel="stylesheet"]')) doc.head.append(sheet.cloneNode(true))
  const view = mount(popup)
  const render: PipRenderer = (layout, quotes, index, scheme, progress, rolls, now) => {
    if (doc.documentElement.dataset.theme !== scheme) doc.documentElement.dataset.theme = scheme
    return view.render(layout, quotes, index, scheme, progress, rolls, now)
  }
  function finish() {
    view.dispose()
    leave(popup)
  }
  popup.addEventListener('pagehide', finish, { once: true })
  return {
    render,
    host: popup,
    close: () => {
      if (!popup.closed) popup.close()
    },
  }
}
