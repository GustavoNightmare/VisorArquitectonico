import { useState, type ReactNode } from 'react';
import { formatoMB } from '../api';
import { IconoArchivo, IconoSubir } from '../visor/iconos';

interface Props {
  id: string;
  etiqueta: string;
  opcional?: boolean;
  accept: string;
  multiple?: boolean;
  archivos: File[];
  alCambiar: (archivos: File[]) => void;
  ayuda?: ReactNode;
  disabled?: boolean;
}

/**
 * Campo de archivo en español con zona para arrastrar y soltar.
 * El <input type="file"> real sigue ahí (oculto a la vista) con su etiqueta, así funciona con teclado
 * y lectores de pantalla; la zona solo es la parte visible y clicable.
 */
export default function CampoArchivo({ id, etiqueta, opcional, accept, multiple, archivos, alCambiar, ayuda, disabled }: Props) {
  const [arrastrando, setArrastrando] = useState(false);
  const total = archivos.reduce((s, a) => s + a.size, 0);

  return (
    <div className="campo campo-archivo">
      <label htmlFor={id}>{etiqueta} {opcional && <small>(opcional)</small>}</label>
      <label
        htmlFor={id} className="zona-archivo" data-arrastrando={arrastrando} data-con-archivo={archivos.length > 0}
        data-desactivado={disabled}
        onDragOver={e => { if (disabled) return; e.preventDefault(); setArrastrando(true); }}
        onDragLeave={() => setArrastrando(false)}
        onDrop={e => {
          e.preventDefault();
          setArrastrando(false);
          if (disabled) return;
          const soltados = Array.from(e.dataTransfer.files);
          if (soltados.length) alCambiar(multiple ? soltados : soltados.slice(0, 1));
        }}
      >
        <input
          id={id} type="file" className="sr" accept={accept} multiple={multiple} disabled={disabled}
          aria-describedby={ayuda ? `${id}-ayuda` : undefined}
          onChange={e => alCambiar(Array.from(e.currentTarget.files ?? []))}
        />
        <span className="zona-icono" aria-hidden="true">{archivos.length ? <IconoArchivo /> : <IconoSubir />}</span>
        <span className="zona-texto" aria-hidden="true">
          {archivos.length === 0 ? (
            <><b>Elegir {multiple ? 'archivos' : 'archivo'}</b> o arrastrar aquí</>
          ) : archivos.length === 1 ? (
            <><b className="nombre-archivo">{archivos[0].name}</b> <small>{formatoMB(archivos[0].size)} · cambiar</small></>
          ) : (
            <><b>{archivos.length} archivos</b> <small>{formatoMB(total)} · cambiar</small></>
          )}
        </span>
      </label>
      {ayuda && <small id={`${id}-ayuda`} className="ayuda-campo">{ayuda}</small>}
    </div>
  );
}
