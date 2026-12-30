import { pipSize, type PipRenderer, type PipLayout, type PipScheme } from './pip-frame.ts'

export function pipMode() {
  if (window.documentPictureInPicture) return 'document'
  if (document.pictureInPictureEnabled && !!HTMLCanvasElement.prototype.captureStream) return 'video'
  return undefined
}

export async function openPipWindow(
  layout: PipLayout,
  scheme: PipScheme,
  mount: (popup: Window) => { render: PipRenderer; dispose: () => void },
  leave: () => void,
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
    leave()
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
