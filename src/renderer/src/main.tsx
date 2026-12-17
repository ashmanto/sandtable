import './assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { TooltipProvider } from './components/ui/tooltip'
import { buildApi } from '../../shared/bridge'
import { webTransport } from './lib/webTransport'

if (!window.sandtable) window.sandtable = buildApi(webTransport())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TooltipProvider>
      <App />
    </TooltipProvider>
  </StrictMode>
)
