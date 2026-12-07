import { useState } from 'react';
import { guardarLuces, type Luz } from '../api';
import type { MotorParque, Snapshot } from './motor';

const CANALES = Array.from({ length: 16 }, (_, i) => i);

interface Props {
  slug: string;
  estado: Snapshot;
  motor: () => MotorParque | null;
}

/** Panel lateral del modo edición: poner faroles, ajustarlos y asignarles un canal de la ESP32. */
export default function EditorLuces({ slug, estado, motor }: Props) {
  const [guardando, setGuardando] = useState(false);
  const [aviso, setAviso] = useState<{ tipo: 'ok' | 'error'; texto: string } | null>(null);
  const sel = estado.luces.find(l => l.id === estado.seleccionada) ?? null;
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

  return (
    <aside className="panel-luces" aria-label="Editor de luces">
      <header>
        <h2>Luces de noche</h2>
        <button type="button" className="cerrar" aria-label="Cerrar editor de luces" onClick={() => motor()?.setEdicion(false)}>×</button>
      </header>
      <p className="ayuda">
        {estado.colocando === 'mover'
          ? 'Haz clic en el modelo donde quieres mover la luz.'
          : 'Haz clic sobre el modelo para poner un farol. Clic en un punto para seleccionarlo.'}
      </p>
      {estado.noche < 0.5 && (
        <button type="button" className="discreto" onClick={() => motor()?.setHora(20, true)}>Ver de noche (8:00 p. m.)</button>
      )}

      {estado.luces.length > 0 ? (
        <ul className="lista-luces">
          {estado.luces.map(l => (
            <li key={l.id}>
              <button
                type="button" aria-pressed={l.id === estado.seleccionada}
                onClick={() => motor()?.seleccionarLuz(l.id)}
                onDoubleClick={() => motor()?.irALuz(l.id)}
              >
                <span className="muestra" style={{ background: l.color }} aria-hidden="true" />
                <span className="nombre">{l.nombre}</span>
                {l.canal !== null && <span className="canal" title="Canal de la maqueta">C{l.canal}</span>}
                {l.origen === 'blender' && <span className="canal" title="Importada desde Blender">B</span>}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="vacio">Todavía no hay luces.</p>
      )}

      {sel && (
        <fieldset className="luz-form">
          <legend>Luz seleccionada</legend>
          <label>Nombre
            <input type="text" maxLength={80} value={sel.nombre} onChange={e => cambiar({ nombre: e.currentTarget.value })} />
          </label>
          <div className="fila">
            <label>Color
              <input type="color" value={sel.color} onChange={e => cambiar({ color: e.currentTarget.value })} />
            </label>
            <label>Canal maqueta
              <select
                value={sel.canal ?? ''}
                onChange={e => cambiar({ canal: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })}
              >
                <option value="">Ninguno</option>
                {CANALES.map(c => <option key={c} value={c}>Canal {c}</option>)}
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
            <button type="button" aria-pressed={estado.colocando === 'mover'} onClick={() => motor()?.moverLuz()}>Mover con clic</button>
            <button type="button" onClick={() => motor()?.irALuz(sel.id)}>Ir</button>
            <button type="button" className="peligro" onClick={() => motor()?.eliminarLuz(sel.id)}>Eliminar</button>
          </div>
        </fieldset>
      )}

      <footer>
        {aviso && <p className={`aviso-mini ${aviso.tipo}`} role="status">{aviso.texto}</p>}
        <button type="button" className="principal" disabled={!estado.lucesCambiadas || guardando} onClick={() => void guardar()}>
          {guardando ? 'Guardando…' : estado.lucesCambiadas ? 'Guardar luces' : 'Luces guardadas'}
        </button>
      </footer>
    </aside>
  );
}
