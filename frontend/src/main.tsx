import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import './estilos.css';

// Guarda en el teléfono/PC los modelos ya descargados: la segunda visita abre casi al instante.
// (Solo funciona en HTTPS o localhost; en http://IP-local el navegador no lo permite y no pasa nada.)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    // Pide que el navegador no borre la caché cuando le falte espacio (si lo permite).
    void navigator.storage?.persist?.().catch(() => undefined);
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
