import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { eliminarProyecto, formatoMB, listarProyectos, reconvertirProyecto, type ProyectoResumen } from '../api';
import { IconoAlerta, IconoAyuda, IconoBasura, IconoFlechaDerecha, IconoMas, IconoRecargar } from '../visor/iconos';
import SubirProyecto from './SubirProyecto';
import GuiaBlender from './GuiaBlender';

type Estado =
  | { tipo: 'cargando' }
  | { tipo: 'error'; mensaje: string }
  | { tipo: 'listo'; proyectos: ProyectoResumen[] };

const INTERVALO_CONSULTA = 3000;
const ETIQUETA_ESTADO = { listo: 'Listo', procesando: 'Convirtiendo', error: 'Con error' } as const;

/** El servidor agrega al mensaje la lista de texturas faltantes; en la tarjeta va aparte y resumida. */
const mensajeLimpio = (mensaje: string) => mensaje.split(/\s+Faltan \d+ textura/)[0];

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

  const abrirSubida = () => { setSubiendo(true); setViendoGuia(false); setAviso(null); };
  const cantidad = estado.tipo === 'listo' ? estado.proyectos.length : null;

  return (
    <>
      <div className="intro">
        <div className="intro-titulo">
          <h1>Proyectos</h1>
          {cantidad !== null && cantidad > 0 && <span className="cuenta">{cantidad} {cantidad === 1 ? 'proyecto' : 'proyectos'}</span>}
        </div>
        <div className="intro-lado">
          <p>Elige un proyecto para recorrerlo en 3D desde el navegador, sin instalar nada.</p>
          <div className="acciones">
            <button type="button" className="con-icono" aria-expanded={viendoGuia} onClick={() => { setViendoGuia(v => !v); setSubiendo(false); }}>
              <IconoAyuda /> {viendoGuia ? 'Cerrar guía' : '¿Cómo usar y exportar?'}
            </button>
            {!subiendo && (
              <button type="button" className="principal con-icono" onClick={abrirSubida}>
                <IconoMas /> Subir proyecto
              </button>
            )}
          </div>
        </div>
      </div>

      {viendoGuia && <GuiaBlender alCerrar={() => setViendoGuia(false)} alIrASubir={abrirSubida} />}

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

      {estado.tipo === 'cargando' && (
        <ul className="catalogo" aria-busy="true" aria-label="Cargando proyectos">
          {[0, 1, 2].map(i => <li key={i} className="tarjeta tarjeta-esqueleto" aria-hidden="true"><span /><span /><span /></li>)}
          <li className="sr" role="status">Cargando proyectos…</li>
        </ul>
      )}

      {estado.tipo === 'error' && (
        <div className="aviso" role="alert">
          <h2>No se pudo cargar el catálogo</h2>
          <p>{estado.mensaje}. Comprueba que el servidor esté encendido.</p>
          <button type="button" className="con-icono" onClick={() => setIntento(n => n + 1)}><IconoRecargar /> Reintentar</button>
        </div>
      )}

      {estado.tipo === 'listo' && estado.proyectos.length === 0 && !subiendo && (
        <div className="aviso vacio-catalogo">
          <h2>Aún no hay proyectos</h2>
          <p>Sube un archivo de Blender (.blend, o un .zip/.rar con sus texturas) y el servidor lo convierte para verlo en 3D.</p>
          <button type="button" className="principal con-icono" onClick={abrirSubida}><IconoMas /> Subir el primero</button>
        </div>
      )}

      {estado.tipo === 'listo' && estado.proyectos.length > 0 && (
        <ul className="catalogo">
          {estado.proyectos.map(p => (
            <li key={p.slug} className="tarjeta" data-estado={p.estado}>
              <div className="tarjeta-cabeza">
                <h2>{p.nombre}</h2>
                <span className="insignia" data-estado={p.estado}>
                  {p.estado === 'procesando' && <span className="girando" aria-hidden="true" />}
                  {ETIQUETA_ESTADO[p.estado]}
                </span>
              </div>
              {p.descripcion && <p className="descripcion">{p.descripcion}</p>}
              {p.estado === 'procesando' && <p className="estado" role="status">Convirtiendo · {p.mensaje}</p>}
              {p.estado === 'error' && <p className="estado error">No se pudo convertir: {p.mensaje}</p>}
              {p.estado === 'listo' && p.mensaje && <p className="estado nota">{mensajeLimpio(p.mensaje)}</p>}
              {p.estado !== 'procesando' && Boolean(p.texturas_faltantes) && (
                <p className="estado falta">
                  <IconoAlerta /> Faltan {p.texturas_faltantes} {p.texturas_faltantes === 1 ? 'textura' : 'texturas'} · <Link to={`/proyectos/${p.slug}`}>Subirlas</Link>
                </p>
              )}
              {p.estado === 'listo' && (
                <p className="datos">{`${p.capas} ${p.capas === 1 ? 'capa' : 'capas'} · ${formatoMB(p.bytes)}`}</p>
              )}
              <div className="acciones-tarjeta">
                {p.estado === 'listo' && (
                  <Link className="boton con-icono" to={`/proyectos/${p.slug}`}>Abrir recorrido <IconoFlechaDerecha /></Link>
                )}
                {p.estado !== 'procesando' && (
                  <>
                    <button type="button" className="secundario con-icono" onClick={() => void reconvertir(p)} aria-label={`Reconvertir ${p.nombre}`}>
                      <IconoRecargar /> Reconvertir
                    </button>
                    <button type="button" className="quitar-proyecto con-icono" onClick={() => void eliminar(p)} aria-label={`Eliminar ${p.nombre}`} title="Eliminar">
                      <IconoBasura /> <span className="texto-eliminar">Eliminar</span>
                    </button>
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
