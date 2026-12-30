import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Buffer } from 'buffer'
import './index.css'
import App from './App.tsx'
import { isIos } from './services/platformService'

// Polyfill Buffer for music-metadata-browser in browser environments
window.Buffer = Buffer;

if (isIos()) {
  // The page goes under the status bar, and the styles leave room for it. Without
  // maximum-scale the iPhone zooms in on every text field.
  document.querySelector('meta[name="viewport"]')
    ?.setAttribute('content', 'width=device-width, initial-scale=1.0, maximum-scale=1.0, viewport-fit=cover');
  document.documentElement.classList.add('ios');
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
