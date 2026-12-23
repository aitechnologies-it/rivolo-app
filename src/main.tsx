import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { registerSW } from 'virtual:pwa-register'
import './index.css'
import App from './App.tsx'
import { installDebugLogsToggle } from './lib/debugLogs'
import { installDiff } from './lib/sequenceDiff'
import { createDiffFactory } from './lib/diffWasm'

registerSW({ immediate: true })
// The optional module is inlined in a precached JS chunk by Vite.
void import('./lib/rivdiff.wasm?init')
  .then(({ default: init }) => init())
  .then(({ exports }) => installDiff(createDiffFactory(exports)))
  .catch(() => { /* Keep synchronous TypeScript alignment. */ })
installDebugLogsToggle()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
