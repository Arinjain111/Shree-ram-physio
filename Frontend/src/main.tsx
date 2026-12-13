import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { UIProvider } from '@/context/UIContext';
import { LayoutProvider } from '@/context/LayoutContext';
import ErrorBoundary from '@/components/ui/ErrorBoundary';
import { logger } from '@/utils/logger';
import App from './App';
import './index.css'

// Global Error Handler for Startup Debugging (uses textContent to prevent XSS)
window.onerror = function(message, source, lineno, colno, error) {
  const errDiv = document.createElement('div');
  errDiv.style.position = 'fixed';
  errDiv.style.top = '0';
  errDiv.style.left = '0';
  errDiv.style.width = '100%';
  errDiv.style.backgroundColor = '#b91c1c';
  errDiv.style.color = 'white';
  errDiv.style.padding = '16px 20px';
  errDiv.style.zIndex = '9999';

  const header = document.createElement('div');
  header.style.display = 'flex';
  header.style.justifyContent = 'space-between';
  header.style.alignItems = 'center';

  const title = document.createElement('h3');
  title.style.margin = '0';
  title.textContent = 'Application Error';

  const closeBtn = document.createElement('button');
  closeBtn.textContent = 'Dismiss';
  closeBtn.style.background = 'rgba(255,255,255,0.2)';
  closeBtn.style.border = 'none';
  closeBtn.style.color = 'white';
  closeBtn.style.padding = '4px 10px';
  closeBtn.style.borderRadius = '6px';
  closeBtn.style.cursor = 'pointer';
  closeBtn.onclick = () => errDiv.remove();

  header.appendChild(title);
  header.appendChild(closeBtn);

  const pre = document.createElement('pre');
  pre.style.marginTop = '8px';
  pre.style.whiteSpace = 'pre-wrap';
  pre.textContent = `${String(message)}\n${source ?? ''}:${lineno ?? 0}:${colno ?? 0}\n${error?.stack ?? ''}`;

  errDiv.appendChild(header);
  errDiv.appendChild(pre);
  document.body.appendChild(errDiv);
};

// Check for electron integration (via preload script with contextIsolation)
try {
  logger.debug('boot', 'Checking Electron integration');
  if (!window.electronAPI) {
    throw new Error('window.electronAPI is not defined. Preload script not loaded?');
  }
  logger.debug('boot', 'Electron API available', { invoke: typeof window.electronAPI.invoke, on: typeof window.electronAPI.on });
} catch (e: any) {
  logger.error('boot', 'Electron integration check failed', { error: e?.message ?? String(e) });
  window.onerror(e.message, 'main.tsx', 0, 0, e);
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <HashRouter>
      <UIProvider>
        <LayoutProvider>
          <ErrorBoundary>
            <App />
          </ErrorBoundary>
        </LayoutProvider>
      </UIProvider>
    </HashRouter>
  </React.StrictMode>,
);
