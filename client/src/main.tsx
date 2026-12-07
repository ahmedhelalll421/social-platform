import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { stripSensitiveUrlParams } from './lib/api'

// A copied link must never carry a session credential into the app.
stripSensitiveUrlParams()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
