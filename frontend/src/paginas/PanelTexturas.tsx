import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { reconvertirProyecto, subirTexturas, type Proyecto, type ResultadoTexturas } from '../api';

const ACEPTA = '.png,.jpg,.jpeg,.tga,.tif,.tiff,.exr,.hdr,.webp,.bmp,.zip,.rar,.7z';

/** Muestra si el proyecto tiene todas sus texturas y permite subir las que faltan. */
export default function PanelTexturas({ proyecto }: { proyecto: Proyecto }) {
  const entrada = useRef<HTMLInputElement>(null);
  const [archivos, setArchivos] = useState<File[]>([]);
  const [estado, setEstado] = useState<'inicial' | 'subiendo' | 'subido' | 'reconvirtiendo' | 'reconvertido'>('inicial');
  const [resultado, setResultado] = useState<ResultadoTexturas | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tex = proyecto.texturas;
  if (!tex || (!tex.total && !tex.faltantes.length)) return null;

  const faltantes = tex.faltantes;
  if (!faltantes.length) {
    return (
      <p className="texturas-ok" role="status">
        ✓ Texturas completas: {tex.total} encontrada(s){tex.reenlazadas ? `, ${tex.reenlazadas} reenlazada(s) automáticamente` : ''}.
      </p>
    );
  }

  const subir = async () => {
    if (!archivos.length) return;
    setEstado('subiendo');
    setError(null);
    try {
      setResultado(await subirTexturas(proyecto.slug, archivos));
      setEstado('subido');
      setArchivos([]);
      if (entrada.current) entrada.current.value = '';
    } catch (e) {
      setError((e as Error).message);
      setEstado('inicial');
    }
  };

  const reconvertir = async () => {
    setEstado('reconvirtiendo');
    setError(null);
    try {
      await reconvertirProyecto(proyecto.slug);
      setEstado('reconvertido');
    } catch (e) {
      setError((e as Error).message);
      setEstado('subido');
    }
  };

  return (
    <section className="panel-texturas" aria-labelledby="titulo-texturas">
      <h2 id="titulo-texturas">Faltan {faltantes.length} de {tex.total || faltantes.length} texturas</h2>
      <p>
        El modelo se ve, pero estos materiales salen sin su imagen. Sube los archivos (sueltos o en un .zip/.rar/.7z,
        con el mismo nombre) y vuelve a convertir: el servidor los encuentra solo.
      </p>
      <details>
        <summary>Ver cuáles faltan</summary>
        <ul className="lista-faltantes">
          {faltantes.map(f => (
            <li key={f.archivo}>
              <code>{f.archivo}</code>
              {f.materiales.length > 0 && <span> · {f.materiales.slice(0, 4).join(', ')}{f.materiales.length > 4 ? '…' : ''}</span>}
            </li>
          ))}
        </ul>
      </details>

      {proyecto.puede_reconvertir === false ? (
        <p className="nota">Este proyecto no se subió desde la página, así que no se le pueden agregar texturas.</p>
      ) : estado === 'reconvertido' ? (
        <p className="aviso-linea" role="status">
          Reconvirtiendo con las texturas nuevas. Puedes seguir el avance en el <Link to="/">catálogo</Link>.
        </p>
      ) : (
        <div className="subir-texturas">
          <input
            ref={entrada} type="file" multiple accept={ACEPTA} aria-label="Archivos de textura"
            onChange={e => setArchivos(Array.from(e.currentTarget.files ?? []))}
          />
          <button type="button" disabled={!archivos.length || estado === 'subiendo'} onClick={() => void subir()}>
            {estado === 'subiendo' ? 'Subiendo…' : `Subir ${archivos.length || ''} archivo(s)`}
          </button>
          {resultado && (
            <div role="status">
              <p>
                Se resolvieron {resultado.resueltas.length} de {faltantes.length}.
                {resultado.siguen_faltando.length > 0 && ` Siguen faltando ${resultado.siguen_faltando.length}: ${resultado.siguen_faltando.slice(0, 6).join(', ')}${resultado.siguen_faltando.length > 6 ? '…' : ''}`}
              </p>
              <button type="button" className="principal" disabled={estado === 'reconvirtiendo'} onClick={() => void reconvertir()}>
                {estado === 'reconvirtiendo' ? 'Enviando…' : 'Reconvertir con las texturas nuevas'}
              </button>
            </div>
          )}
        </div>
      )}
      {error && <p className="estado error" role="alert">{error}</p>}
    </section>
  );
}
