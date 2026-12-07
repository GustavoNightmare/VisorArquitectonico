import { useCallback, useEffect, useRef, useState } from 'react';
import { formatoMB, type Proyecto } from '../api';
import { bytesCalidad, calidadesDisponibles, calidadInicial, guardarCalidad, type Calidad } from './calidad';

const NOMBRE_CALIDAD: Record<Calidad, string> = { liviana: 'Ligera', media: 'Media', completa: 'Completa' };
import EditorLuces from './EditorLuces';
import Gizmo from './Gizmo';
import {
  IconoBombillo, IconoCamara, IconoCapas, IconoCentrar, IconoCheck, IconoLuna, IconoMaqueta, IconoMas,
  IconoMenos, IconoSol,
} from './iconos';
import { MotorParque, snapshotInicial, type EstadoCapa, type Snapshot } from './motor';
import { PINES_DEFECTO } from './luces';
import { etiquetaHora } from './sol';
import { useMaqueta } from './useMaqueta';

const numero = new Intl.NumberFormat('es', { maximumFractionDigits: 0 });
/** «Jardin_hojas_piedra_2» → «Jardin hojas piedra 2» */
const nombreLegible = (texto: string) => texto.replace(/[_.]+/g, ' ').replace(/\s+/g, ' ').trim();

function ChipCapa({ capa, alPulsar }: { capa: EstadoCapa; alPulsar: () => void }) {
  const cargada = capa.estado === 'ok';
  const texto = nombreLegible(capa.etiqueta);
  const ayuda = capa.estado === 'pendiente' ? 'En espera' : capa.estado === 'cargando' ? 'Cargando…' : capa.estado === 'error' ? 'No se pudo cargar' : undefined;
  return (
    <li>
      <button
        type="button" className="chip-capa" data-estado={capa.estado}
        aria-pressed={cargada ? capa.visible : undefined} disabled={!cargada}
        title={ayuda ? `${texto} · ${ayuda}` : capa.visible ? `Ocultar ${texto}` : `Mostrar ${texto}`}
        onClick={alPulsar}
      >
        <span className="marca" aria-hidden="true">
          {capa.estado === 'cargando' || capa.estado === 'pendiente' ? <span className="girando" /> : capa.visible && cargada ? <IconoCheck /> : null}
        </span>
        <span className="texto">{texto}</span>
        {ayuda && <span className="sr">{ayuda}</span>}
      </button>
    </li>
  );
}

export default function Visor({ proyecto }: { proyecto: Proyecto }) {
  const escenario = useRef<HTMLDivElement>(null);
  const ejes = useRef<(SVGGElement | null)[]>([]);
  const motorRef = useRef<MotorParque | null>(null);
  const [calidad, setCalidad] = useState<Calidad>(() => calidadInicial(proyecto));
  const [estado, setEstado] = useState<Snapshot>(() => snapshotInicial(proyecto, calidad));
  const motor = useCallback(() => motorRef.current, []);
  const calidades = calidadesDisponibles(proyecto);
  const masLiviana = calidades[0];
  const [sincronizar, setSincronizar] = useState(true);
  const maqueta = useMaqueta(proyecto.slug, estado.luces, estado.noche, sincronizar);

  useEffect(() => {
    setEstado(snapshotInicial(proyecto, calidad));
    const m = new MotorParque({
      escenario: escenario.current!,
      proyecto,
      calidad,
      alCambiar: setEstado,
      ejes: () => ejes.current,
    });
    motorRef.current = m;
    void m.iniciar();
    return () => {
      m.destruir();
      motorRef.current = null;
    };
  }, [proyecto, calidad]);

  /** Cambiar de calidad vuelve a abrir el modelo con la otra versión (y se recuerda para la próxima vez). */
  const elegirCalidad = (nueva: Calidad) => {
    if (nueva === calidad) return;
    guardarCalidad(nueva);
    setCalidad(nueva);
  };

  const listo = estado.fase === 'listo' || estado.fase === 'completo';
  const m = () => motorRef.current;
  const etiquetaVista = (clave: string) => proyecto.vistas.find(v => v.clave === clave)?.etiqueta ?? clave;
  const esCamara = (clave: string) => proyecto.vistas.find(v => v.clave === clave)?.tipo === 'camara_gltf';
  const camaras = estado.vistas.filter(esCamara);
  const vistasFijas = estado.vistas.filter(k => !esCamara(k));
  const esNoche = estado.noche >= 0.5;
  const cargadas = estado.capas.filter(c => c.estado === 'ok');
  const visibles = cargadas.filter(c => c.visible).length;
  const conectada = Boolean(maqueta?.conectada);
  const disp = maqueta?.dispositivo;

  return (
    <section className="viewer" aria-label={`Visor de ${proyecto.nombre}`}>
      <div className="stage" ref={escenario}>
        <Gizmo motor={motor} activo={listo} ejesRef={ejes} />
        <p className="plate caps" data-state={estado.fase === 'error' ? 'error' : estado.fase === 'cargando' ? 'loading' : estado.fase === 'listo' && estado.capas.some(c => c.estado === 'cargando') ? 'loading' : 'ready'} role="status">
          {estado.rotulo}
        </p>
        {estado.edicion && listo && <EditorLuces slug={proyecto.slug} estado={estado} motor={motor} pines={maqueta?.dispositivo?.pines ?? PINES_DEFECTO} />}
        {(estado.fase === 'cargando' || estado.fase === 'error') && (
          <div className="overlay">
            <div className="notice">
              <h2>{estado.titulo}</h2>
              <p>{estado.detalle}</p>
              {estado.fase === 'cargando' && (
                <progress max={100} value={estado.progreso ?? undefined} aria-label="Progreso de descarga" />
              )}
              {estado.fase === 'cargando' && masLiviana !== calidad && (
                <button type="button" className="enlace-aviso" onClick={() => elegirCalidad(masLiviana)}>
                  ¿Va lento? Abrir la versión {NOMBRE_CALIDAD[masLiviana].toLowerCase()} ({formatoMB(bytesCalidad(proyecto, masLiviana))})
                </button>
              )}
              {estado.fase === 'error' && (
                <button className="retry" type="button" onClick={() => location.reload()}>Reintentar</button>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="controles">
        {/* ── Cámara ── */}
        <fieldset className="caja caja-camara" disabled={!listo}>
          <legend><IconoCamara /> Cámara</legend>
          <div className="fila-caja">
            <div className="segmentado" role="group" aria-label="Vista">
              {vistasFijas.map(clave => (
                <button key={clave} type="button" aria-pressed={estado.vista === clave} onClick={() => m()?.setVista(clave)}>
                  {etiquetaVista(clave)}
                </button>
              ))}
            </div>
            <div className="grupo-iconos" role="group" aria-label="Zoom">
              <button type="button" className="boton-icono" aria-label="Alejar" title="Alejar" onClick={() => m()?.zoom(1.25)}><IconoMenos /></button>
              <button type="button" className="boton-icono" aria-label="Acercar" title="Acercar" onClick={() => m()?.zoom(0.8)}><IconoMas /></button>
              <button type="button" className="boton-icono" aria-label="Volver al encuadre inicial" title="Volver al encuadre inicial" onClick={() => m()?.setVista(estado.vistas[0])}><IconoCentrar /></button>
            </div>
          </div>
          {camaras.length > 0 && (
            <label className="campo-caja">
              <span>Cámaras de Blender</span>
              <select
                value={camaras.includes(estado.vista) ? estado.vista : ''}
                onChange={e => e.currentTarget.value && m()?.setVista(e.currentTarget.value)}
              >
                <option value="">Elegir una de {camaras.length}…</option>
                {camaras.map(clave => <option key={clave} value={clave}>{nombreLegible(etiquetaVista(clave))}</option>)}
              </select>
            </label>
          )}
        </fieldset>

        {/* ── Ambiente ── */}
        <fieldset className="caja caja-ambiente" disabled={!listo}>
          <legend>{esNoche ? <IconoLuna /> : <IconoSol />} Ambiente</legend>
          <div className="hora">
            <label htmlFor="hour" className="sr">Hora del día</label>
            <input
              type="range" id="hour" min={0} max={24} step={0.25} value={estado.hora}
              onChange={e => m()?.setHora(Number(e.currentTarget.value))}
              onPointerUp={e => m()?.setHora(Number(e.currentTarget.value), true)}
            />
            <output htmlFor="hour">{etiquetaHora(estado.hora)}</output>
          </div>
          <div className="fila-caja">
            <div className="segmentado" role="group" aria-label="Momento del día">
              <button type="button" aria-pressed={!esNoche} onClick={() => m()?.setHora(12, true)}><IconoSol /> Día</button>
              <button type="button" aria-pressed={esNoche} onClick={() => m()?.setHora(20, true)}><IconoLuna /> Noche</button>
            </div>
            <label className="interruptor">
              <input type="checkbox" role="switch" checked={estado.sombras} onChange={() => m()?.alternarSombras()} />
              <span className="pista" aria-hidden="true" />
              Sombras
            </label>
          </div>
          {calidades.length > 1 && (
            <div className="campo-caja">
              <span id="titulo-calidad">Calidad del modelo</span>
              <div className="segmentado segmentado-calidad" role="group" aria-labelledby="titulo-calidad">
                {calidades.map(c => (
                  <button key={c} type="button" aria-pressed={calidad === c} onClick={() => elegirCalidad(c)}>
                    {NOMBRE_CALIDAD[c]} <small>{formatoMB(bytesCalidad(proyecto, c))}</small>
                  </button>
                ))}
              </div>
            </div>
          )}
        </fieldset>

        {/* ── Luces y maqueta ── */}
        <fieldset className="caja caja-luces" disabled={!listo}>
          <legend><IconoBombillo /> Luces y maqueta</legend>
          <button
            type="button" className="boton-ancho" aria-pressed={estado.edicion}
            onClick={() => m()?.setEdicion(!estado.edicion)}
          >
            <IconoBombillo />
            <span>Editar luces</span>
            <span className="contador" aria-label={`${estado.luces.length} luces`}>{estado.luces.length}</span>
          </button>
          <div className="estado-maqueta" data-conectada={conectada ? 'si' : 'no'} role="status">
            <IconoMaqueta />
            <span>
              <b>{conectada ? 'Maqueta conectada' : 'Maqueta desconectada'}</b>
              <small>
                {conectada && disp
                  ? `${disp.pines?.length || disp.canales} salidas${disp.rssi !== null ? ` · señal ${disp.rssi} dBm` : ''}`
                  : 'La página funciona igual sin ella'}
              </small>
            </span>
          </div>
          <label className="interruptor" data-inactivo={!conectada}>
            <input type="checkbox" role="switch" checked={sincronizar} disabled={!conectada} onChange={() => setSincronizar(s => !s)} />
            <span className="pista" aria-hidden="true" />
            Encender faroles con la hora
          </label>
        </fieldset>

        {/* ── Capas ── */}
        {estado.capas.length > 0 && (
          <fieldset className="caja caja-capas">
            <legend>
              <IconoCapas /> Capas
              <small>
                {cargadas.length < estado.capas.filter(c => c.estado !== 'error').length
                  ? `Cargando ${cargadas.length + 1} de ${estado.capas.length}`
                  : `${visibles} de ${cargadas.length} visibles`}
              </small>
            </legend>
            <div className="acciones-capas">
              <button type="button" className="enlace" disabled={!cargadas.length || visibles === cargadas.length} onClick={() => m()?.mostrarCapas(true)}>Mostrar todas</button>
              <button type="button" className="enlace" disabled={!visibles} onClick={() => m()?.mostrarCapas(false)}>Ocultar todas</button>
            </div>
            <ul className="lista-capas">
              {estado.capas.map(c => <ChipCapa key={c.clave} capa={c} alPulsar={() => m()?.alternarCapa(c.clave)} />)}
            </ul>
          </fieldset>
        )}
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
