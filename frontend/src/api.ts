export interface CapaApi {
  clave: string;
  etiqueta: string;
  url: string;
  base: boolean;
  bytes: number;
}

export interface VistaApi {
  clave: string;
  etiqueta: string;
  tipo: 'direccion' | 'fija' | 'camara_gltf';
  datos: Record<string, unknown>;
}

export type EstadoProyecto = 'procesando' | 'listo' | 'error';

export interface Proyecto {
  slug: string;
  nombre: string;
  descripcion: string;
  estado: EstadoProyecto;
  mensaje: string;
  hora_inicial: number;
  cielo_url: string | null;
  capas: CapaApi[];
  vistas: VistaApi[];
  bytes: number;
}

export interface ProyectoResumen {
  slug: string;
  nombre: string;
  descripcion: string;
  estado: EstadoProyecto;
  mensaje: string;
  capas: number;
  bytes: number;
}

export class ErrorApi extends Error {
  constructor(readonly estado: number, mensaje: string) {
    super(mensaje);
  }
}

async function detalleError(respuesta: Response): Promise<string> {
  try {
    const cuerpo = await respuesta.json();
    if (typeof cuerpo?.detail === 'string') return cuerpo.detail;
  } catch { /* sin cuerpo JSON */ }
  return `El servidor respondió ${respuesta.status}`;
}

async function pedir<T>(url: string, signal?: AbortSignal): Promise<T> {
  const respuesta = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  if (!respuesta.ok) throw new ErrorApi(respuesta.status, `El servidor respondió ${respuesta.status}`);
  return respuesta.json() as Promise<T>;
}

export const listarProyectos = (signal?: AbortSignal) => pedir<ProyectoResumen[]>('/api/proyectos', signal);

export const obtenerProyecto = (slug: string, signal?: AbortSignal) =>
  pedir<Proyecto>(`/api/proyectos/${encodeURIComponent(slug)}`, signal);

export const formatoMB = (bytes: number) =>
  bytes < 100_000
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${(bytes / 1e6).toLocaleString('es', { maximumFractionDigits: bytes < 1e7 ? 1 : 0 })} MB`;

export async function eliminarProyecto(slug: string): Promise<void> {
  const respuesta = await fetch(`/api/proyectos/${encodeURIComponent(slug)}`, { method: 'DELETE' });
  if (!respuesta.ok) throw new ErrorApi(respuesta.status, await detalleError(respuesta));
}

export async function reconvertirProyecto(slug: string): Promise<void> {
  const respuesta = await fetch(`/api/proyectos/${encodeURIComponent(slug)}/reconvertir`, { method: 'POST' });
  if (!respuesta.ok) throw new ErrorApi(respuesta.status, await detalleError(respuesta));
}

export interface DatosSubida {
  nombre: string;
  descripcion: string;
  archivo: File;
  texturas?: File | null;
}

/** Sube con XMLHttpRequest para poder mostrar el avance (fetch no informa el progreso de subida). */
export function subirProyecto(datos: DatosSubida, alAvanzar: (fraccion: number) => void, signal?: AbortSignal): Promise<ProyectoResumen> {
  const form = new FormData();
  form.append('nombre', datos.nombre);
  form.append('descripcion', datos.descripcion);
  form.append('archivo', datos.archivo);
  if (datos.texturas) form.append('texturas', datos.texturas);
  return new Promise((resolver, rechazar) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/proyectos');
    xhr.responseType = 'json';
    xhr.upload.onprogress = e => { if (e.lengthComputable) alAvanzar(e.loaded / e.total); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolver(xhr.response as ProyectoResumen);
      else rechazar(new ErrorApi(xhr.status, typeof xhr.response?.detail === 'string' ? xhr.response.detail : `El servidor respondió ${xhr.status}`));
    };
    xhr.onerror = () => rechazar(new ErrorApi(0, 'Se perdió la conexión con el servidor'));
    xhr.onabort = () => rechazar(new DOMException('Subida cancelada', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort());
    xhr.send(form);
  });
}
