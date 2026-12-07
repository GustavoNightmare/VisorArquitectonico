import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ErrorApi, formatoMB, obtenerProyecto, type Proyecto } from '../api';
import { IconoFlechaIzquierda } from '../visor/iconos';
import Visor from '../visor/Visor';
import PanelTexturas from './PanelTexturas';

type Estado =
  | { tipo: 'cargando' }
  | { tipo: 'error'; mensaje: string; noExiste: boolean }
  | { tipo: 'listo'; proyecto: Proyecto };

export default function VisorProyecto() {
  const { slug = '' } = useParams();
  const [estado, setEstado] = useState<Estado>({ tipo: 'cargando' });

  useEffect(() => {
    const control = new AbortController();
    setEstado({ tipo: 'cargando' });
    obtenerProyecto(slug, control.signal)
      .then(proyecto => {
        document.title = `${proyecto.nombre} · Visor arquitectónico`;
        setEstado({ tipo: 'listo', proyecto });
      })
      .catch(error => {
        if (control.signal.aborted) return;
        const noExiste = error instanceof ErrorApi && error.estado === 404;
        setEstado({ tipo: 'error', mensaje: String(error?.message || error), noExiste });
      });
    return () => control.abort();
  }, [slug]);

  if (estado.tipo === 'cargando') return <p className="aviso" role="status">Cargando el proyecto…</p>;
  if (estado.tipo === 'error') {
    return (
      <div className="aviso" role="alert">
        <h1>{estado.noExiste ? 'Este proyecto no existe' : 'No se pudo abrir el proyecto'}</h1>
        {!estado.noExiste && <p>{estado.mensaje}</p>}
        <p><Link to="/">Volver al catálogo</Link></p>
      </div>
    );
  }

  const { proyecto } = estado;
  if (proyecto.estado !== 'listo') {
    return (
      <div className="aviso" role="status">
        <h1>{proyecto.nombre}</h1>
        <p>{proyecto.estado === 'procesando' ? `Todavía se está convirtiendo: ${proyecto.mensaje}` : `No se pudo convertir: ${proyecto.mensaje}`}</p>
        <p><Link to="/" className="volver"><IconoFlechaIzquierda /> Volver al catálogo</Link></p>
        {proyecto.estado === 'error' && <PanelTexturas proyecto={proyecto} />}
      </div>
    );
  }
  return (
    <>
      <div className="intro intro-proyecto">
        <div>
          <Link to="/" className="volver"><IconoFlechaIzquierda /> Catálogo</Link>
          <h1>{proyecto.nombre}</h1>
        </div>
        <div className="intro-lado">
          <p>{proyecto.descripcion || 'Desplázate por el proyecto y gira alrededor de la zona que estés viendo.'}</p>
          <p className="datos">{proyecto.capas.length} {proyecto.capas.length === 1 ? 'capa' : 'capas'} · {formatoMB(proyecto.bytes)}</p>
        </div>
      </div>
      <PanelTexturas proyecto={proyecto} />
      <Visor key={proyecto.slug} proyecto={proyecto} />
    </>
  );
}
