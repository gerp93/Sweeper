import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import AuthGate from './components/AuthGate';
import './index.css';
// Last, so the phone layout wins over every rule above it.
import './mobile.css';
import { markWebMode } from './utils/platform';
import { createWebApi } from './webApi';

// No Electron preload means the page was opened from a Sweeper server (a browser, a phone, or the desktop app's
// window onto the server): talk to the server over HTTP. In the desktop app's own window (Local mode) the preload
// is there and everything is exactly as it always was.
if (typeof window.electronAPI === 'undefined') {
  window.electronAPI = createWebApi();
  markWebMode();
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AuthGate>
      <App />
    </AuthGate>
  </React.StrictMode>
);
