import { useEffect, useRef, useState } from 'react';
import { COMPRIMIDOS, esArchivoComprimido, formatoMB, subirProyecto, type ProyectoResumen } from '../api';
import { IconoCerrar } from '../visor/iconos';
import CampoArchivo from './CampoArchivo';

interface Props {
  alSubir: (proyecto: ProyectoResumen) => void;
  alCerrar: () => void;
}

type Estado = { tipo: 'editando'; error?: string } | { tipo: 'subiendo'; avance: number };

export default function SubirProyecto({ alSubir, alCerrar }: Props) {
  const [estado, setEstado] = useState<Estado>({ tipo: 'editando' });
  const [archivo, setArchivo] = useState<File | null>(null);
  const [texturas, setTexturas] = useState<File | null>(null);
  const nombreRef = useRef<HTMLInputElement>(null);
  const control = useRef<AbortController | null>(null);

  useEffect(() => {
    nombreRef.current?.focus();
    return () => control.current?.abort();
  }, []);

  const esComprimido = Boolean(archivo && esArchivoComprimido(archivo.name));
  const subiendo = estado.tipo === 'subiendo';

  async function enviar(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const datos = new FormData(e.currentTarget);
    const nombre = String(datos.get('nombre') ?? '').trim();
    if (!nombre) return setEstado({ tipo: 'editando', error: 'Escribe un nombre para el proyecto.' });
    if (!archivo) return setEstado({ tipo: 'editando', error: 'Elige el archivo .blend, .zip o .rar del proyecto.' });
    if (!archivo.name.toLowerCase().endsWith('.blend') && !esArchivoComprimido(archivo.name)) {
      return setEstado({ tipo: 'editando', error: 'El archivo principal debe ser .blend, .zip, .rar o .7z.' });
    }
    if (texturas && !esArchivoComprimido(texturas.name)) {
      return setEstado({ tipo: 'editando', error: 'Las texturas deben ir comprimidas en .zip, .rar o .7z.' });
    }

    control.current = new AbortController();
    setEstado({ tipo: 'subiendo', avance: 0 });
    try {
      const proyecto = await subirProyecto(
        { nombre, descripcion: String(datos.get('descripcion') ?? ''), archivo, texturas },
        avance => setEstado({ tipo: 'subiendo', avance }),
        control.current.signal,
      );
      alSubir(proyecto);
    } catch (error) {
      if ((error as Error).name === 'AbortError') return setEstado({ tipo: 'editando' });
      setEstado({ tipo: 'editando', error: `${(error as Error).message}.` });
    }
  }

  const total = (archivo?.size ?? 0) + (texturas?.size ?? 0);

  return (
    <form className="subida panel" onSubmit={enviar} aria-labelledby="titulo-subida" noValidate>
      <header className="panel-cabecera">
        <h2 id="titulo-subida">Subir proyecto</h2>
        <button type="button" className="boton-icono" aria-label="Cerrar" title="Cerrar" disabled={subiendo} onClick={alCerrar}>
          <IconoCerrar />
        </button>
      </header>

      <div className="subida-columnas">
        <div className="subida-datos">
          <div className="campo">
            <label htmlFor="subida-nombre">Nombre</label>
            <input id="subida-nombre" ref={nombreRef} name="nombre" required maxLength={120} disabled={subiendo} placeholder="Ej. Casa Los Álamos" />
          </div>
          <div className="campo">
            <label htmlFor="subida-descripcion">Descripción <small>(opcional)</small></label>
            <textarea id="subida-descripcion" name="descripcion" maxLength={600} rows={3} disabled={subiendo} placeholder="Para qué es, cliente, etapa…" />
          </div>
        </div>
        <div className="subida-archivos">
          <CampoArchivo
            id="subida-archivo" etiqueta="Archivo de Blender" accept={`.blend,${COMPRIMIDOS}`} disabled={subiendo}
            archivos={archivo ? [archivo] : []} alCambiar={a => setArchivo(a[0] ?? null)}
            ayuda={<>Un <b>.blend</b>, o un <b>.zip</b>, <b>.rar</b> o <b>.7z</b> con el .blend y sus texturas.</>}
          />
          <CampoArchivo
            id="subida-texturas" etiqueta="Texturas y recursos" opcional accept={COMPRIMIDOS} disabled={subiendo}
            archivos={texturas ? [texturas] : []} alCambiar={a => setTexturas(a[0] ?? null)}
            ayuda={esComprimido ? 'Solo si faltan cosas en el comprimido principal.' : 'La carpeta de texturas, HDRI, etc. comprimida en .zip, .rar o .7z.'}
          />
        </div>
      </div>

      <details className="ayuda">
        <summary>¿Cómo preparo los archivos?</summary>
        <ul>
          <li>
            <b>Opción más fácil:</b> en Blender ve a <span className="ruta-menu">Archivo › Datos externos › Empaquetar recursos</span> y guarda.
            Las texturas quedan dentro del .blend y basta con subir ese único archivo.
          </li>
          <li>
            <b>Si las texturas están en otra carpeta</b> (como <code>diseno_parque</code>): sube el .blend y, en
            «Texturas y recursos», esa carpeta comprimida. O comprime todo junto en un solo archivo.
          </li>
          <li>No importa que las rutas del .blend sean de otro computador: las texturas se buscan por nombre de archivo.</li>
          <li>Cada colección principal del .blend se vuelve una capa que se puede mostrar u ocultar, y cada cámara se vuelve una vista.</li>
        </ul>
      </details>

      {estado.tipo === 'editando' && estado.error && <p className="error" role="alert">{estado.error}</p>}

      {subiendo && (
        <div className="avance" role="status">
          <progress max={1} value={estado.avance} aria-label="Progreso de subida" />
          <span>
            {estado.avance < 1
              ? `Subiendo… ${Math.floor(estado.avance * 100)} % de ${formatoMB(total)}`
              : 'Verificando archivos…'}
          </span>
        </div>
      )}

      <div className="acciones">
        <button type="submit" className="principal" disabled={subiendo}>{subiendo ? 'Subiendo…' : 'Subir y convertir'}</button>
        {subiendo && <button type="button" onClick={() => control.current?.abort()}>Cancelar subida</button>}
      </div>
    </form>
  );
}
