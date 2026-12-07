import type { CapaApi, Proyecto } from '../api';

/**
 * 'liviana': la más simple; carga en segundos en cualquier celular.
 * 'media':   término medio; más detalle y sigue fluida en celulares.
 * 'completa': la original optimizada (para PC).
 */
export type Calidad = 'liviana' | 'media' | 'completa';

// v2: al aparecer la versión media, la elección anterior (ligera/completa) se vuelve a decidir.
const CLAVE = 'visor-calidad-v2';

/** El proyecto trae esa versión en todas sus capas. */
export function tieneCalidad(p: Proyecto, calidad: Calidad): boolean {
  if (calidad === 'completa') return true;
  const total = calidad === 'liviana' ? p.bytes_liviano : p.bytes_media;
  const url = (c: CapaApi) => (calidad === 'liviana' ? c.url_liviana : c.url_media);
  return Boolean(total) && p.capas.length > 0 && p.capas.every(c => Boolean(url(c)));
}

/** Versiones disponibles, de más simple a más completa. */
export const calidadesDisponibles = (p: Proyecto): Calidad[] =>
  (['liviana', 'media', 'completa'] as Calidad[]).filter(c => tieneCalidad(p, c));

export const bytesCalidad = (p: Proyecto, calidad: Calidad) =>
  calidad === 'liviana' ? p.bytes_liviano ?? 0 : calidad === 'media' ? p.bytes_media ?? 0 : p.bytes;

/** Celulares, tablets y equipos con poca memoria. */
export function esEquipoLimitado(): boolean {
  if (typeof window === 'undefined') return false;
  const tactil = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const memoria = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return tactil || (memoria !== undefined && memoria <= 4) || window.innerWidth < 760;
}

/** Lo que eligió la persona antes; si nunca eligió: media en celulares (o ligera si no hay media), completa en PC. */
export function calidadInicial(p: Proyecto): Calidad {
  const disponibles = calidadesDisponibles(p);
  try {
    const guardada = localStorage.getItem(CLAVE) as Calidad | null;
    if (guardada && disponibles.includes(guardada)) return guardada;
  } catch {
    /* almacenamiento bloqueado (modo privado): se decide por el equipo */
  }
  if (!esEquipoLimitado()) return 'completa';
  return disponibles.includes('media') ? 'media' : disponibles[0];
}

export function guardarCalidad(calidad: Calidad) {
  try {
    localStorage.setItem(CLAVE, calidad);
  } catch {
    /* sin almacenamiento: solo vale para esta visita */
  }
}

export function urlCapa(capa: CapaApi, calidad: Calidad): string {
  if (calidad === 'liviana' && capa.url_liviana) return capa.url_liviana;
  if (calidad === 'media' && capa.url_media) return capa.url_media;
  return capa.url;
}
