import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../index.css'
import { App } from '../ui/App'
import { Framed } from '../ui/Framed'
import type { Connector } from './connectors'
import { KeyboardStore } from './keyboard-store'

export function mount(connectors: Connector[]): void {
  const root = createRoot(document.getElementById('root')!)
  // GitHub Pages cannot send frame-ancestors or X-Frame-Options, so the page itself refuses to run
  // in a frame, where the framing page could lay its own content over Connect or Save.
  if (window.top !== window.self) {
    root.render(<Framed />)
    return
  }
  const store = new KeyboardStore()
  root.render(
    <StrictMode>
      <App store={store} connectors={connectors} />
    </StrictMode>,
  )
}
