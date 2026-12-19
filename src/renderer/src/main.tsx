import './assets/main.css'

import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { MacUnreachable } from './components/MacUnreachable'
import { PairPhone } from './components/PairPhone'
import { TooltipProvider } from './components/ui/tooltip'
import { buildApi } from '../../shared/bridge'
import { reachesMac, webTransport } from './lib/webTransport'

const root = createRoot(document.getElementById('root')!)
const show = (view: ReactNode): void =>
  root.render(
    <StrictMode>
      <TooltipProvider>{view}</TooltipProvider>
    </StrictMode>
  )

if (!window.sandtable) {
  const transport = webTransport()
  document.documentElement.dataset.web = ''
  transport.onUnauthorized(() => show(<PairPhone onPaired={() => location.reload()} />))
  transport.onUnreachable(() =>
    show(<MacUnreachable reaches={reachesMac} onReached={() => location.reload()} />)
  )
  const worker = navigator.serviceWorker
  if (worker?.controller)
    worker.addEventListener('controllerchange', () => location.reload(), { once: true })
  worker?.register('/sw.js').catch(() => {})
  window.sandtable = buildApi(transport)
}
show(<App />)
