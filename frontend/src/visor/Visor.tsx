import { useCallback, useEffect, useRef, useState } from 'react';
import type { Proyecto } from '../api';
import Gizmo from './Gizmo';
import { MotorParque, snapshotInicial, type Snapshot } from './motor';
import { etiquetaHora } from './sol';

const numero = new Intl.NumberFormat('es', { maximumFractionDigits: 0 });

export default function Visor({ proyecto }: { proyecto: Proyecto }) {
  const escenario = useRef<HTMLDivElement>(null);
  const ejes = useRef<(SVGGElement | null)[]>([]);
  const motorRef = useRef<MotorParque | null>(null);
  const [estado, setEstado] = useState<Snapshot>(() => snapshotInicial(proyecto));
  const motor = useCallback(() => motorRef.current, []);

  useEffect(() => {
    const m = new MotorParque({
      escenario: escenario.current!,
      proyecto,
      alCambiar: setEstado,
      ejes: () => ejes.current,
    });
    motorRef.current = m;
    void m.iniciar();
    return () => {
      m.destruir();
      motorRef.current = null;
    };
  }, [proyecto]);

  const listo = estado.fase === 'listo' || estado.fase === 'completo';
  const etiquetaVista = (clave: string) => proyecto.vistas.find(v => v.clave === clave)?.etiqueta ?? clave;
  const capasVisibles = estado.capas.filter(c => c.estado === 'ok');
  // Con muchas cámaras de Blender, van en una lista desplegable para no llenar la barra.
  const esCamara = (clave: string) => proyecto.vistas.find(v => v.clave === clave)?.tipo === 'camara_gltf';
  const camaras = estado.vistas.filter(esCamara);
  const camarasEnLista = camaras.length > 3 ? camaras : [];
  const botonesVista = estado.vistas.filter(k => !camarasEnLista.includes(k));

  return (
    <section className="viewer" aria-label={`Visor de ${proyecto.nombre}`}>
      <div className="stage" ref={escenario}>
        <Gizmo motor={motor} activo={listo} ejesRef={ejes} />
        <p className="plate caps" data-state={estado.fase === 'error' ? 'error' : estado.fase === 'cargando' ? 'loading' : estado.fase === 'listo' && estado.capas.some(c => c.estado === 'cargando') ? 'loading' : 'ready'} role="status">
          {estado.rotulo}
        </p>
        {(estado.fase === 'cargando' || estado.fase === 'error') && (
          <div className="overlay">
            <div className="notice">
              <h2>{estado.titulo}</h2>
              <p>{estado.detalle}</p>
              {estado.fase === 'cargando' && (
                <progress max={100} value={estado.progreso ?? undefined} aria-label="Progreso de descarga" />
              )}
              {estado.fase === 'error' && (
                <button className="retry" type="button" onClick={() => location.reload()}>Reintentar</button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="tools">
        <div className="group" role="group" aria-label="Vistas de cámara">
          <span className="group-label caps" aria-hidden="true">Vistas</span>
          {botonesVista.map(clave => (
            <button key={clave} type="button" data-mode={clave} aria-pressed={estado.vista === clave} disabled={!listo} onClick={() => motorRef.current?.setVista(clave)}>
              {etiquetaVista(clave)}
            </button>
          ))}
          {camarasEnLista.length > 0 && (
            <select
              aria-label="Cámaras de Blender" disabled={!listo}
              value={camarasEnLista.includes(estado.vista) ? estado.vista : ''}
              onChange={e => e.currentTarget.value && motorRef.current?.setVista(e.currentTarget.value)}
            >
              <option value="">Cámaras de Blender ({camarasEnLista.length})…</option>
              {camarasEnLista.map(clave => <option key={clave} value={clave}>{etiquetaVista(clave)}</option>)}
            </select>
          )}
        </div>
        <div className="group" role="group" aria-label="Zoom y encuadre">
          <button type="button" id="shadows" aria-pressed={estado.sombras} disabled={!listo} onClick={() => motorRef.current?.alternarSombras()}>Sombras</button>
          <button type="button" className="zoom" aria-label="Alejar" disabled={!listo} onClick={() => motorRef.current?.zoom(1.25)}>−</button>
          <button type="button" className="zoom" aria-label="Acercar" disabled={!listo} onClick={() => motorRef.current?.zoom(0.8)}>+</button>
          <button type="button" disabled={!listo} onClick={() => motorRef.current?.setVista(estado.vistas[0])}>Restablecer</button>
        </div>
        {capasVisibles.length > 0 && (
          <div className="group" role="group" aria-label="Capas del proyecto">
            <span className="group-label caps" aria-hidden="true">Capas</span>
            {capasVisibles.map(c => (
              <button key={c.clave} type="button" data-layer={c.clave} aria-pressed={c.visible} onClick={() => motorRef.current?.alternarCapa(c.clave)}>
                {c.etiqueta}
              </button>
            ))}
          </div>
        )}
        <div className="group sun" role="group" aria-label="Hora del día">
          <label className="group-label caps" htmlFor="hour">Hora del día</label>
          <input
            type="range" id="hour" min={6} max={18} step={0.25}
            value={estado.hora} disabled={!listo}
            onChange={e => motorRef.current?.setHora(Number(e.currentTarget.value))}
          />
          <output htmlFor="hour">{etiquetaHora(estado.hora)}</output>
        </div>
      </div>

      <footer className="foot">
        <p id="interaccion">Arrastra para desplazarte · Arrastra la esfera para girar · Rueda o pellizca para acercarte</p>
        <p id="teclado">Con el modelo enfocado: flechas para desplazar y Mayús + flechas para girar.</p>
        <p className="metrics">
          <span title="Triángulos dibujados en el último fotograma">
            {estado.triangulos === null ? '— triángulos' : `${numero.format(estado.triangulos)} triángulos`}
          </span>
        </p>
      </footer>
    </section>
  );
}
