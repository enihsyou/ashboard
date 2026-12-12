import { createRoot } from 'react-dom/client'
import { App } from './app'
import './styles/theme.css'
import './styles/dropdowns.css'
import './styles/layout.css'
import './styles/panels.css'

createRoot(document.getElementById('root')!).render(<App />)
