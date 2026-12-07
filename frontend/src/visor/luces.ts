import * as THREE from 'three';
import type { Luz } from '../api';

/**
 * Luces artificiales del modo noche.
 *
 * Cada luz tiene: un halo (sprite aditivo, barato) y un punto de agarre de tamaño fijo en pantalla
 * para seleccionarla en modo edición. Solo POOL luces son PointLight reales: las más cercanas a la
 * zona que se mira. El número de PointLight nunca cambia, así three.js no recompila los shaders
 * al mover la cámara o agregar luces (con cientos de faroles seguiría siendo fluido).
 */
const POOL = 8;
const CANDELA_MAX = 60; // intensidad 100 % → 60 cd (a 5 m ilumina como el sol del visor)
const COLOR_SELECCION = new THREE.Color('#2fd0ff');

function texturaHalo(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.18, 'rgba(255,255,255,.75)');
    g.addColorStop(0.45, 'rgba(255,255,255,.18)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function texturaAgarre(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.beginPath();
    ctx.arc(32, 32, 24, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,1)';
    ctx.fill();
    ctx.lineWidth = 7;
    ctx.strokeStyle = 'rgba(20,30,25,.9)';
    ctx.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

interface Marcador {
  luz: Luz;
  grupo: THREE.Group;
  halo: THREE.Sprite;
  agarre: THREE.Sprite;
}

export class GestorLuces {
  readonly grupo = new THREE.Group();
  private readonly pool: THREE.PointLight[] = [];
  private readonly marcadores = new Map<string, Marcador>();
  private readonly texHalo = texturaHalo();
  private readonly texAgarre = texturaAgarre();
  private noche = 0;
  private edicion = false;
  private seleccionada: string | null = null;
  private readonly foco = new THREE.Vector3();
  private readonly tmp = new THREE.Vector3();

  constructor() {
    this.grupo.name = 'luces-artificiales';
    for (let i = 0; i < POOL; i += 1) {
      const l = new THREE.PointLight(0xffffff, 0, 10, 2);
      l.castShadow = false;
      l.visible = true;
      this.pool.push(l);
      this.grupo.add(l);
    }
  }

  get lista(): Luz[] {
    return [...this.marcadores.values()].map(m => m.luz);
  }

  /** Reemplaza todas las luces. */
  fijar(luces: Luz[]) {
    for (const id of [...this.marcadores.keys()]) this.quitarMarcador(id);
    for (const luz of luces) this.crearMarcador(luz);
    this.refrescar();
  }

  agregar(luz: Luz) {
    this.crearMarcador(luz);
    this.refrescar();
  }

  actualizar(id: string, cambios: Partial<Luz>) {
    const m = this.marcadores.get(id);
    if (!m) return;
    m.luz = { ...m.luz, ...cambios };
    this.aplicarMarcador(m);
    this.refrescar();
  }

  eliminar(id: string) {
    this.quitarMarcador(id);
    if (this.seleccionada === id) this.seleccionada = null;
    this.refrescar();
  }

  setNoche(n: number) {
    this.noche = n;
    this.refrescar();
  }

  setEdicion(activa: boolean) {
    this.edicion = activa;
    this.refrescar();
  }

  seleccionar(id: string | null) {
    this.seleccionada = id;
    this.refrescar();
  }

  /** Punto (en coordenadas del modelo) alrededor del cual se encienden las PointLight reales. */
  setFoco(punto: THREE.Vector3) {
    if (this.foco.distanceToSquared(punto) < 1) return;
    this.foco.copy(punto);
    this.asignarPool();
  }

  /** Agarres para seleccionar con el ratón (solo en modo edición). */
  objetosSeleccionables(): THREE.Object3D[] {
    return this.edicion ? [...this.marcadores.values()].map(m => m.agarre) : [];
  }

  destruir() {
    this.fijar([]);
    this.texHalo.dispose();
    this.texAgarre.dispose();
    this.pool.forEach(l => l.dispose());
  }

  // ─────────────────────────────────────────────

  private crearMarcador(luz: Luz) {
    const grupo = new THREE.Group();
    grupo.name = `luz-${luz.id}`;
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.texHalo, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false,
    }));
    halo.raycast = () => {}; // el halo no se selecciona
    const agarre = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.texAgarre, sizeAttenuation: false, depthTest: false, transparent: true, toneMapped: false,
    }));
    agarre.renderOrder = 10;
    agarre.userData.luzId = luz.id;
    grupo.add(halo, agarre);
    this.grupo.add(grupo);
    const m = { luz, grupo, halo, agarre };
    this.marcadores.set(luz.id, m);
    this.aplicarMarcador(m);
  }

  private quitarMarcador(id: string) {
    const m = this.marcadores.get(id);
    if (!m) return;
    this.grupo.remove(m.grupo);
    m.halo.material.dispose();
    m.agarre.material.dispose();
    this.marcadores.delete(id);
  }

  private aplicarMarcador(m: Marcador) {
    m.grupo.position.fromArray(m.luz.posicion);
    const tam = THREE.MathUtils.clamp(m.luz.alcance * 0.35, 0.6, 12);
    m.halo.scale.setScalar(tam);
    m.halo.material.color.set(m.luz.color);
  }

  private refrescar() {
    const n = this.noche;
    for (const m of this.marcadores.values()) {
      const nivel = m.luz.intensidad / 100;
      m.halo.visible = n > 0.02 && nivel > 0;
      m.halo.material.opacity = Math.min(1, n * (0.35 + 0.65 * nivel));
      const sel = m.luz.id === this.seleccionada;
      m.agarre.visible = this.edicion;
      m.agarre.scale.setScalar(sel ? 0.034 : 0.022);
      if (sel) m.agarre.material.color.copy(COLOR_SELECCION);
      else m.agarre.material.color.set(m.luz.color);
    }
    this.asignarPool();
  }

  private asignarPool() {
    const n = this.noche;
    const cercanas = n > 0.02
      ? [...this.marcadores.values()]
          .filter(m => m.luz.intensidad > 0)
          .map(m => ({ m, d: this.tmp.fromArray(m.luz.posicion).distanceToSquared(this.foco) }))
          .sort((a, b) => a.d - b.d)
          .slice(0, POOL)
      : [];
    this.pool.forEach((l, i) => {
      const c = cercanas[i];
      if (!c) {
        l.intensity = 0;
        return;
      }
      l.position.fromArray(c.m.luz.posicion);
      l.color.set(c.m.luz.color);
      l.distance = c.m.luz.alcance;
      l.intensity = (c.m.luz.intensidad / 100) * CANDELA_MAX * n;
    });
  }
}

/** GPIO de cada canal según el firmware (config.h). La ESP32 1.1+ informa los suyos y reemplazan a estos. */
export const PINES_DEFECTO = [25, 26, 27, 14, 16, 17, 18, 19];

/** «GPIO 25» para el canal 0, etc. */
export function etiquetaPin(canal: number, pines: number[]): string {
  const pin = pines[canal];
  return pin === undefined ? `Salida ${canal + 1} (sin pin)` : `GPIO ${pin}`;
}

/** Brillo (0–100) que debe tener cada canal de la ESP32 según las luces y el nivel de noche. */
export function brillosPorCanal(luces: Luz[], noche: number): { canal: number; brillo: number }[] {
  const canales = new Map<number, number>();
  for (const l of luces) {
    if (l.canal === null || l.canal === undefined) continue;
    const brillo = Math.round(l.intensidad * noche);
    canales.set(l.canal, Math.max(canales.get(l.canal) ?? 0, brillo));
  }
  return [...canales.entries()].sort((a, b) => a[0] - b[0]).map(([canal, brillo]) => ({ canal, brillo }));
}

export function nuevaId(): string {
  return `l-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}
