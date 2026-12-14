import { useState } from 'react'
import './focus-layout.css'

export function useFocusLayout() {
  const [enabled, setEnabled] = useState(false)
  return {
    enabled,
    control: <label className="clock-voice developer-action">
      主图优先（实验）
      <input type="checkbox" role="switch" checked={enabled} onChange={event => setEnabled(event.target.checked)} />
    </label>,
  }
}
