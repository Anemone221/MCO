import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import { installGlobalErrorReporting } from './lib/reportError';
import { initTheme } from './theme';
import './styles.css';

installGlobalErrorReporting();
initTheme();

const container = document.getElementById('root');
if (!container) throw new Error('Root element #root not found');

createRoot(container).render(
  <StrictMode>
    {/* Last resort: App.tsx has a per-page boundary that keeps the sidebar up;
        this one only catches a failure in the shell itself. */}
    <ErrorBoundary scope="app">
      <HashRouter>
        <App />
      </HashRouter>
    </ErrorBoundary>
  </StrictMode>,
);
