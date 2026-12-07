export type Vector3Tupla = [number, number, number];

/** "15.5" → "3:30 p. m." */
export function etiquetaHora(hora: number): string {
  let h = Math.floor(hora);
  let m = Math.round((hora - h) * 60);
  if (m === 60) { h += 1; m = 0; }
  h = ((h % 24) + 24) % 24;
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
}

/**
 * Trayectoria del sol para un lugar cerca del ecuador (Colombia): sale por el este (+X) a las 6,
 * pasa un poco hacia el sur (+Z) al mediodía y se pone por el oeste (−X) a las 18.
 * Devuelve la dirección unitaria hacia el sol en coordenadas de Three.js (Y arriba).
 */
export function direccionSol(hora: number, inclinacion = 0.32): Vector3Tupla {
  const t = (Math.min(Math.max((hora - 6) / 12, 0), 1)) * Math.PI;
  const x = Math.cos(t);
  const y = Math.max(Math.sin(t), 0.035) * Math.cos(inclinacion);
  const z = Math.sin(t) * Math.sin(inclinacion);
  const largo = Math.hypot(x, y, z);
  return [x / largo, y / largo, z / largo];
}

const suave = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

/** Intensidades según la altura del sol (componente Y de su dirección). */
export function luzSegunAltura(altura: number, conCielo: boolean) {
  return {
    sol: 2.4 + 1.4 * suave(0.03, 0.6, altura),
    relleno: (conCielo ? 0.07 : 0.4) + 0.2 * altura,
    entorno: 0.1 + 0.26 * altura,
    /** 0 = luz blanca de mediodía, 1 = luz anaranjada de amanecer/atardecer. */
    calidez: 1 - suave(0.06, 0.55, altura),
  };
}

/**
 * 0 = de día, 1 = de noche. La transición dura el crepúsculo (≈ 5:15–6:35 y 17:25–18:45).
 * Se basa en la altura que tendría el sol si siguiera su arco por debajo del horizonte.
 */
export function nivelNoche(hora: number): number {
  const altura = Math.sin((Math.PI * (hora - 6)) / 12);
  return 1 - suave(-0.2, 0.15, altura);
}

export const elevacionGrados = (altura: number) => Math.round((Math.asin(altura) * 180) / Math.PI);
