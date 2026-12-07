import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { eliminarProyecto, formatoMB, listarProyectos, reconvertirProyecto, type ProyectoResumen } from '../api';
import SubirProyecto from './SubirProyecto';
import GuiaBlender from './GuiaBlender';

type Estado =
  | { tipo: 'cargando' }
  | { tipo: 'error'; mensaje: string }
  | { tipo: 'listo'; proyectos: ProyectoResumen[] };

const INTERVALO_CONSULTA = 3000;

export default function Catalogo() {
  const [estado, setEstado] = useState<Estado>({ tipo: 'cargando' });
  const [intento, setIntento] = useState(0);
  const [subiendo, setSubiendo] = useState(false);
  const [viendoGuia, setViendoGuia] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);

  const cargar = useCallback((signal?: AbortSignal, silencioso = false) => {
    if (!silencioso) setEstado({ tipo: 'cargando' });
    return listarProyectos(signal)
      .then(proyectos => setEstado({ tipo: 'listo', proyectos }))
      .catch(error => {
        if (!signal?.aborted && !silencioso) setEstado({ tipo: 'error', mensaje: String(error?.message || error) });
      });
  }, []);

  useEffect(() => {
    const control = new AbortController();
    void cargar(control.signal);
    return () => control.abort();
  }, [cargar, intento]);

  // Mientras haya proyectos convirtiéndose, se consulta el estado cada pocos segundos.
  const hayProcesando = estado.tipo === 'listo' && estado.proyectos.some(p => p.estado === 'procesando');
  useEffect(() => {
    if (!hayProcesando) return;
    const control = new AbortController();
    const id = window.setInterval(() => void cargar(control.signal, true), INTERVALO_CONSULTA);
    return () => { control.abort(); window.clearInterval(id); };
  }, [hayProcesando, cargar]);

  async function eliminar(p: ProyectoResumen) {
    if (!window.confirm(`¿Eliminar «${p.nombre}»? Se borran sus archivos convertidos del servidor.`)) return;
    try {
      await eliminarProyecto(p.slug);
      setAviso(`Se eliminó «${p.nombre}».`);
      void cargar(undefined, true);
    } catch (error) {
      setAviso(`No se pudo eliminar: ${(error as Error).message}`);
    }
  }

  async function reconvertir(p: ProyectoResumen) {
    try {
      await reconvertirProyecto(p.slug);
      setAviso(`«${p.nombre}» se está convirtiendo de nuevo.`);
      void cargar(undefined, true);
    } catch (error) {
      setAviso(`No se pudo reconvertir: ${(error as Error).message}`);
    }
  }

  return (
    <>
      <div className="intro">
        <div>
          <p className="caps">Catálogo</p>
          <h1>Proyectos</h1>
        </div>
        <div className="intro-lado">
          <p>Elige un proyecto para recorrerlo en 3D desde el navegador, sin instalar nada.</p>
          <div className="acciones">
            <button type="button" aria-expanded={viendoGuia} onClick={() => { setViendoGuia(v => !v); setSubiendo(false); }}>
              {viendoGuia ? 'Cerrar guía' : '¿Cómo usar y exportar?'}
            </button>
            {!subiendo && (
              <button type="button" className="principal" onClick={() => { setSubiendo(true); setViendoGuia(false); setAviso(null); }}>
                + Subir proyecto
              </button>
            )}
          </div>
        </div>
      </div>

      {viendoGuia && (
        <GuiaBlender
          alCerrar={() => setViendoGuia(false)}
          alIrASubir={() => {
            setViendoGuia(false);
            setSubiendo(true);
            setAviso(null);
          }}
        />
      )}

      {subiendo && (
        <SubirProyecto
          alCerrar={() => setSubiendo(false)}
          alSubir={p => {
            setSubiendo(false);
            setAviso(`«${p.nombre}» se subió. Se está convirtiendo; puedes seguir usando la página.`);
            void cargar(undefined, true);
          }}
        />
      )}

      {aviso && <p className="aviso-linea" role="status">{aviso}</p>}

      {estado.tipo === 'cargando' && <p className="aviso" role="status">Cargando proyectos…</p>}

      {estado.tipo === 'error' && (
        <div className="aviso" role="alert">
          <h2>No se pudo cargar el catálogo</h2>
          <p>{estado.mensaje}. Comprueba que el servidor esté encendido.</p>
          <button type="button" onClick={() => setIntento(n => n + 1)}>Reintentar</button>
        </div>
      )}

      {estado.tipo === 'listo' && estado.proyectos.length === 0 && !subiendo && (
        <div className="aviso">
          <h2>Aún no hay proyectos</h2>
          <p>Pulsa «Subir proyecto» para agregar el primero.</p>
        </div>
      )}

      {estado.tipo === 'listo' && estado.proyectos.length > 0 && (
        <ul className="catalogo">
          {estado.proyectos.map(p => (
            <li key={p.slug} className="tarjeta" data-estado={p.estado}>
              <h2>{p.nombre}</h2>
              {p.descripcion && <p>{p.descripcion}</p>}
              {p.estado === 'procesando' && (
                <p className="estado" role="status"><span className="girando" aria-hidden="true" />Convirtiendo · {p.mensaje}</p>
              )}
              {p.estado === 'error' && <p className="estado error">No se pudo convertir: {p.mensaje}</p>}
              {p.estado === 'listo' && p.mensaje && <p className="estado nota">{p.mensaje}</p>}
              {p.estado !== 'procesando' && Boolean(p.texturas_faltantes) && (
                <p className="estado falta">
                  Faltan {p.texturas_faltantes} textura(s) · <Link to={`/proyectos/${p.slug}`}>Subirlas</Link>
                </p>
              )}
              <p className="caps datos">
                {p.estado === 'listo' ? `${p.capas} ${p.capas === 1 ? 'capa' : 'capas'} · ${formatoMB(p.bytes)}` : p.estado === 'procesando' ? 'En proceso' : 'Con error'}
              </p>
              <div className="acciones">
                {p.estado === 'listo' && <Link className="boton" to={`/proyectos/${p.slug}`}>Abrir recorrido</Link>}
                {p.estado !== 'procesando' && (
                  <>
                    <button type="button" className="discreto" onClick={() => void reconvertir(p)} aria-label={`Reconvertir ${p.nombre}`}>Reconvertir</button>
                    <button type="button" className="discreto" onClick={() => void eliminar(p)} aria-label={`Eliminar ${p.nombre}`}>Eliminar</button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
