import { createRoot } from 'react-dom/client'
import 'misans/lib/Normal/MiSansVF.min.css'
import { App } from './app'
import './styles/theme.css'
import './styles/layout.css'
import './styles/panels.css'

createRoot(document.getElementById('root')!).render(<App />)
