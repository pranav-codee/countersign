// Entry point of the Countersign ledger export page (D77). Theming first, so the --ds-* design
// tokens follow the viewer's light or dark mode; styles.css falls back to light values if it fails.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
import { App } from './App';

async function start(): Promise<void> {
  try {
    await view.theme.enable();
  } catch {
    console.warn('Ledger export: theme unavailable');
  }
  const root = document.getElementById('root');
  if (!root) return;
  createRoot(root).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void start();
