import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { QuickCaptureWindowShell } from './components/QuickCaptureWindowShell'
import './index.css'
import './styles/magic-welcome.css'

const root = document.getElementById('root')
if (!root) throw new Error('Thiếu #root')

const isQuickCaptureMode =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('mode') === 'quick-capture'

createRoot(root).render(
  <StrictMode>
    {isQuickCaptureMode ? <QuickCaptureWindowShell /> : <App />}
  </StrictMode>,
)
