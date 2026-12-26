import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';
import './media-layout.css';
import './public.css';
import './media-social.css';
import './home-update.css';
import './christmas.css';
import './christmas-in-july.css';
import './new-year.css';
import './valentine.css';
import './easter.css';
import './april-fools.css';
import './halloween.css';
import './home-shelves.css';
import './club-home.css';

function registerMediaRoomServiceWorker() {
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;
  window.addEventListener('load', () => {
    const manifestUrl = document.querySelector('link[rel="manifest"]')?.href;
    if (!manifestUrl) return;
    const workerUrl = new URL('sw.js', manifestUrl);
    const scope = new URL('./', manifestUrl).pathname;
    navigator.serviceWorker.register(workerUrl, { scope }).catch(() => {
      // Installation support is progressive; the web experience remains usable.
    });
  });
}

const tv = document.body.dataset.edition === 'tv';
if (!tv) registerMediaRoomServiceWorker();

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App tv={tv} />
  </React.StrictMode>,
);
