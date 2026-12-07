import type { CapaApi, Proyecto } from '../api';

/** 'liviana': versión para celulares (más simple y comprimida). 'completa': la original optimizada. */
export type Calidad = 'liviana' | 'completa';

const CLAVE = 'visor-calidad';

/** El proyecto trae versión liviana en todas sus capas. */
export const tieneLiviana = (p: Proyecto) =>
  Boolean(p.bytes_liviano) && p.capas.length > 0 && p.capas.every(c => Boolean(c.url_liviana));

/** Celulares, tablets y equipos con poca memoria. */
export function esEquipoLimitado(): boolean {
  if (typeof window === 'undefined') return false;
  const tactil = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const memoria = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return tactil || (memoria !== undefined && memoria <= 4) || window.innerWidth < 760;
}

/** Lo que eligió la persona antes; si nunca eligió, ligera en celulares y completa en PC. */
export function calidadInicial(p: Proyecto): Calidad {
  if (!tieneLiviana(p)) return 'completa';
  try {
    const guardada = localStorage.getItem(CLAVE);
    if (guardada === 'liviana' || guardada === 'completa') return guardada;
  } catch {
    /* almacenamiento bloqueado (modo privado): se decide por el equipo */
  }
  return esEquipoLimitado() ? 'liviana' : 'completa';
}

export function guardarCalidad(calidad: Calidad) {
  try {
    localStorage.setItem(CLAVE, calidad);
  } catch {
    /* sin almacenamiento: solo vale para esta visita */
  }
}

export const urlCapa = (capa: CapaApi, calidad: Calidad) =>
  calidad === 'liviana' && capa.url_liviana ? capa.url_liviana : capa.url;
