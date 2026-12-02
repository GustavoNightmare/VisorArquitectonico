import { lazy, Suspense } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import Catalogo from './paginas/Catalogo';

// El visor (Three.js) se descarga solo al abrir un proyecto.
const VisorProyecto = lazy(() => import('./paginas/VisorProyecto'));

export default function App() {
  return (
    <div className="shell">
      <header className="mast">
        <Link to="/" className="brand">
          <svg aria-hidden="true" width="28" height="28" viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="1.4">
            <circle cx="14" cy="14" r="12.5" />
            <path d="M7 19V11l7-4 7 4v8M11 19v-5h6v5" strokeLinejoin="round" />
          </svg>
          Visor arquitectónico
        </Link>
        <span className="caps">Prototipo · 02</span>
      </header>
      <main>
        <Suspense fallback={<p className="aviso">Cargando el visor…</p>}>
          <Routes>
            <Route path="/" element={<Catalogo />} />
            <Route path="/proyectos/:slug" element={<VisorProyecto />} />
            <Route path="*" element={<NoEncontrado />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  );
}

function NoEncontrado() {
  return (
    <div className="aviso">
      <h1>Página no encontrada</h1>
      <p><Link to="/">Volver al catálogo</Link></p>
    </div>
  );
}
