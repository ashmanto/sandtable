import './assets/main.css'

import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { PairPhone } from './components/PairPhone'
import { TooltipProvider } from './components/ui/tooltip'
import { buildApi } from '../../shared/bridge'
import { webTransport } from './lib/webTransport'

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
  window.sandtable = buildApi(transport)
}
show(<App />)
