import { useState } from 'react';
import { guardarLuces, type Luz } from '../api';
import { IconoCerrar, IconoCheck, IconoLuna, IconoMas } from './iconos';
import { etiquetaPin } from './luces';
import type { MotorParque, Snapshot } from './motor';

interface Props {
  slug: string;
  estado: Snapshot;
  motor: () => MotorParque | null;
  /** GPIO de cada canal de la ESP32 (índice = canal). */
  pines: number[];
}

/**
 * Editor de luces. En pantallas anchas es un panel lateral; en el celular, una hoja inferior
 * que se puede plegar para dejar libre el modelo.
 */
export default function EditorLuces({ slug, estado, motor, pines }: Props) {
  const [guardando, setGuardando] = useState(false);
  const [plegado, setPlegado] = useState(false);
  const [aviso, setAviso] = useState<{ tipo: 'ok' | 'error'; texto: string } | null>(null);
  const sel = estado.luces.find(l => l.id === estado.seleccionada) ?? null;
  const agregando = estado.colocando === 'agregar';
  const moviendo = estado.colocando === 'mover';
  const cambiar = (cambios: Partial<Luz>) => sel && motor()?.actualizarLuz(sel.id, cambios);

  const guardar = async () => {
    setGuardando(true);
    setAviso(null);
    try {
      const guardadas = await guardarLuces(slug, estado.luces);
      motor()?.lucesGuardadas(guardadas);
      setAviso({ tipo: 'ok', texto: `Guardadas ${guardadas.length} luz(es).` });
    } catch (error) {
      setAviso({ tipo: 'error', texto: `No se pudieron guardar: ${(error as Error).message}` });
    } finally {
      setGuardando(false);
    }
  };

  const ayuda = moviendo
    ? 'Toca el modelo donde quieres mover la luz.'
    : agregando
      ? 'Toca el modelo para poner luces. Puedes poner todas las que quieras.'
      : 'Pulsa «Agregar luz» y toca el modelo. Toca un punto para seleccionarlo.';

  return (
    <aside className="panel-luces" data-plegado={plegado} aria-label="Editor de luces">
      <header>
        <h2>Luces <small>({estado.luces.length})</small></h2>
        <button type="button" className="icono" aria-expanded={!plegado} onClick={() => setPlegado(p => !p)}>
          {plegado ? 'Mostrar' : 'Ocultar'}
        </button>
        <button type="button" className="icono" aria-label="Cerrar editor de luces" title="Cerrar" onClick={() => motor()?.setEdicion(false)}><IconoCerrar /></button>
      </header>

      <div className="barra-luces">
        <button type="button" className="agregar" aria-pressed={agregando} onClick={() => motor()?.modoAgregar()}>
          {agregando ? <><IconoCheck /> Agregando (tocar para parar)</> : <><IconoMas /> Agregar luz</>}
        </button>
        <button
          type="button" className="principal" disabled={!estado.lucesCambiadas || guardando}
          onClick={() => void guardar()}
        >
          {guardando ? 'Guardando…' : estado.lucesCambiadas ? 'Guardar' : 'Guardado'}
        </button>
      </div>
      <p className="ayuda" role="status">{ayuda}</p>
      {aviso && <p className={`aviso-mini ${aviso.tipo}`} role="status">{aviso.texto}</p>}

      {!plegado && (
        <div className="cuerpo-luces">
          {estado.noche < 0.5 && (
            <button type="button" className="discreto con-icono" onClick={() => motor()?.setHora(20, true)}><IconoLuna /> Ver de noche (8:00 p. m.)</button>
          )}

          {estado.luces.length > 0 ? (
            <ul className="lista-luces">
              {estado.luces.map(l => (
                <li key={l.id}>
                  <button
                    type="button" className="elegir" aria-pressed={l.id === estado.seleccionada}
                    onClick={() => motor()?.seleccionarLuz(l.id === estado.seleccionada ? null : l.id)}
                    onDoubleClick={() => motor()?.irALuz(l.id)}
                  >
                    <span className="muestra" style={{ background: l.color }} aria-hidden="true" />
                    <span className="nombre">{l.nombre}</span>
                    {l.canal !== null && <span className="canal" title="Pin de salida de la ESP32">{etiquetaPin(l.canal, pines)}</span>}
                    {l.origen === 'blender' && <span className="canal" title="Importada desde Blender">B</span>}
                  </button>
                  <button type="button" className="quitar" aria-label={`Quitar ${l.nombre}`} title="Quitar" onClick={() => motor()?.eliminarLuz(l.id)}><IconoCerrar /></button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="vacio">Todavía no hay luces.</p>
          )}

          {sel && (
            <fieldset className="luz-form">
              <legend>{sel.nombre}</legend>
              <label>Nombre
                <input type="text" maxLength={80} value={sel.nombre} onChange={e => cambiar({ nombre: e.currentTarget.value })} />
              </label>
              <div className="fila">
                <label>Color
                  <input type="color" value={sel.color} onChange={e => cambiar({ color: e.currentTarget.value })} />
                </label>
                <label>Pin en la maqueta
                  <select
                    value={sel.canal ?? ''}
                    onChange={e => cambiar({ canal: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })}
                  >
                    <option value="">Sin conectar</option>
                    {pines.map((pin, canal) => <option key={canal} value={canal}>GPIO {pin}</option>)}
                    {sel.canal !== null && sel.canal >= pines.length && <option value={sel.canal}>{etiquetaPin(sel.canal, pines)}</option>}
                  </select>
                </label>
              </div>
              <label>Intensidad <output>{sel.intensidad} %</output>
                <input type="range" min={0} max={100} step={1} value={sel.intensidad} onChange={e => cambiar({ intensidad: Number(e.currentTarget.value) })} />
              </label>
              <label>Alcance <output>{sel.alcance} m</output>
                <input type="range" min={1} max={60} step={0.5} value={sel.alcance} onChange={e => cambiar({ alcance: Number(e.currentTarget.value) })} />
              </label>
              <div className="fila xyz">
                {(['X', 'Altura', 'Z'] as const).map((eje, i) => (
                  <label key={eje}>{eje}
                    <input
                      type="number" step={0.1} value={sel.posicion[i]}
                      onChange={e => {
                        const v = Number(e.currentTarget.value);
                        if (!Number.isFinite(v)) return;
                        const posicion = [...sel.posicion] as [number, number, number];
                        posicion[i] = v;
                        cambiar({ posicion });
                      }}
                    />
                  </label>
                ))}
              </div>
              <div className="fila acciones-luz">
                <button type="button" aria-pressed={moviendo} onClick={() => motor()?.moverLuz()}>Mover</button>
                <button type="button" onClick={() => motor()?.irALuz(sel.id)}>Ir</button>
                <button type="button" className="peligro" onClick={() => motor()?.eliminarLuz(sel.id)}>Quitar</button>
              </div>
            </fieldset>
          )}

          {estado.luces.length > 1 && (
            <button
              type="button" className="discreto peligro"
              onClick={() => { if (confirm(`¿Quitar las ${estado.luces.length} luces? (Si no guardas, puedes recargar para deshacer.)`)) motor()?.eliminarTodas(); }}
            >
              Quitar todas
            </button>
          )}
        </div>
      )}
    </aside>
  );
}
