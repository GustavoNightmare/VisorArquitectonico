import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import type { CapaApi, Luz, Proyecto } from '../api';
import { urlCapa, type Calidad } from './calidad';
import { GestorLuces, nuevaId } from './luces';
import { direccionSol, elevacionGrados, luzSegunAltura, nivelNoche } from './sol';

export type Fase = 'cargando' | 'listo' | 'completo' | 'error';

export interface EstadoCapa {
  clave: string;
  etiqueta: string;
  estado: 'pendiente' | 'cargando' | 'ok' | 'error';
  visible: boolean;
}

/** Estado que el motor comparte con React. Solo cambia en eventos puntuales, no en cada fotograma. */
export interface Snapshot {
  fase: Fase;
  rotulo: string;
  titulo: string;
  detalle: string;
  progreso: number | null;
  error: string | null;
  vista: string;
  vistas: string[];
  capas: EstadoCapa[];
  sombras: boolean;
  hora: number;
  triangulos: number | null;
  /** 0 = día, 1 = noche */
  noche: number;
  luces: Luz[];
  /** Modo edición de luces: clic en el modelo para poner un farol. */
  edicion: boolean;
  seleccionada: string | null;
  /** 'agregar': cada toque en el modelo pone una luz. 'mover': el próximo toque mueve la seleccionada. */
  colocando: 'agregar' | 'mover' | null;
  lucesCambiadas: boolean;
}

export interface OpcionesMotor {
  escenario: HTMLElement;
  proyecto: Proyecto;
  alCambiar: (estado: Snapshot) => void;
  ejes: () => (SVGGElement | null)[];
  /** 'liviana' y 'media' usan los modelos simplificados y ajustes de rendimiento para celulares. */
  calidad?: Calidad;
}

type Encuadre = { position: THREE.Vector3; target: THREE.Vector3 };

declare global {
  interface Window {
    __park?: Record<string, unknown> & { render: { active: boolean; frames: number; triangles: number | null } };
    __parkDebug?: Record<string, unknown>;
  }
}

const Y = new THREE.Vector3(0, 1, 0);
const SOL_MEDIODIA = new THREE.Color('#fff2dc');
const SOL_BAJO = new THREE.Color('#ff9550');
const CIELO_MEDIODIA = new THREE.Color('#c9d9e4');
const CIELO_BAJO = new THREE.Color('#e6bf9c');
// Objetos muy numerosos o planos: no proyectan sombra (rendimiento y acné de sombra).
const DENSOS = /vegetacion_baja|weblote_personas|rio_rocas/;
const SIN_SOMBRA = /terreno|rio_agua|enredadera|calzada|anden|demarcaci/;
const DIRECCION_DEFECTO = new THREE.Vector3(1, 0.9, 1.25).normalize();
const CIELO_NOCHE = new THREE.Color('#0d1624');
const RELLENO_DIA = new THREE.Color('#eaf1ff');
const SUELO_DIA = new THREE.Color('#b3a588');
const LUNA = new THREE.Color('#7d8fc4');
const SUELO_NOCHE = new THREE.Color('#1c1f26');
const ALTURA_LUZ = 0.4; // metros sobre el punto donde se hace clic

/** Libera de la GPU la geometría, materiales y texturas de un modelo que ya no se usa. */
function liberar(raiz: THREE.Object3D) {
  raiz.traverse(obj => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      for (const value of Object.values(mat)) if (value instanceof THREE.Texture) value.dispose();
      mat.dispose();
    }
  });
}

export function snapshotInicial(p: Proyecto, calidad: Calidad = 'completa'): Snapshot {
  return {
    fase: 'cargando',
    rotulo: 'Cargando modelo',
    titulo: 'Cargando el proyecto',
    detalle: 'Preparando el visor 3D…',
    progreso: null,
    error: null,
    vista: p.vistas[0]?.clave ?? 'orbita',
    vistas: p.vistas.filter(v => v.tipo !== 'camara_gltf').map(v => v.clave),
    capas: p.capas.filter(c => !c.base).map(c => ({ clave: c.clave, etiqueta: c.etiqueta, estado: 'pendiente', visible: true })),
    // En las versiones para celular las sombras empiezan apagadas: cuestan casi otro cuadro completo.
    sombras: calidad === 'completa',
    hora: p.hora_inicial,
    triangulos: null,
    noche: nivelNoche(p.hora_inicial),
    luces: p.luces ?? [],
    edicion: false,
    seleccionada: null,
    colocando: null,
    lucesCambiadas: false,
  };
}

export class MotorParque {
  readonly canvas = document.createElement('canvas');
  private readonly camera = new THREE.PerspectiveCamera(43, 1, 0.1, 1000);
  private readonly scene = new THREE.Scene();
  private readonly sun = new THREE.DirectionalLight(0xfff2dc, 2.4);
  private readonly fill = new THREE.HemisphereLight(0xeaf1ff, 0xb3a588, 0.9);
  private renderer?: THREE.WebGLRenderer;
  private controls?: OrbitControls;
  private extent = new THREE.Vector3();
  private radius = 0;
  private readonly direcciones = new Map<string, { dir: THREE.Vector3; cenital: boolean }>();
  private readonly encuadres = new Map<string, Encuadre>();
  private readonly objetosCapa = new Map<string, THREE.Object3D>();
  private dirty = false;
  private frameId = 0;
  private ancho = 0;
  private alto = 0;
  private readonly sunDir = new THREE.Vector3();
  private sunTimer = 0;
  private fitTimer = 0;
  private lastShadow = 0;
  private bumpTile?: HTMLCanvasElement;
  private readonly relieves = new Map<number, THREE.Texture>();
  private destruido = false;
  private readonly limpiezas: (() => void)[] = [];
  private readonly luces = new GestorLuces();
  private pivot?: THREE.Group;
  /** Altura del piso del modelo (coordenadas del GLB): se usa si el toque no da contra nada. */
  private sueloY = 0;
  private readonly raycaster = new THREE.Raycaster();
  private toque: { x: number; y: number; t: number } | null = null;
  private estado: Snapshot;
  private readonly debug: NonNullable<Window['__park']>;
  private readonly captura = new URLSearchParams(location.search).has('captura');
  private readonly t = {
    local: new THREE.Vector3(),
    sph: new THREE.Spherical(),
    right: new THREE.Vector3(),
    forward: new THREE.Vector3(),
    shift: new THREE.Vector3(),
    inv: new THREE.Quaternion(),
    proj: new THREE.Vector3(),
  };

  /** Ligera o media: ajustes de rendimiento para celulares. */
  private readonly liviana: boolean;
  private readonly calidad: Calidad;

  constructor(private readonly o: OpcionesMotor) {
    this.calidad = o.calidad ?? 'completa';
    this.liviana = this.calidad !== 'completa';
    this.estado = snapshotInicial(o.proyecto, o.calidad);
    this.debug = {
      ready: false, error: null, status: 'loading', cameraMode: this.estado.vista,
      render: { active: false, frames: 0, triangles: null }, layers: {}, complete: undefined,
      sun: null, environment: null, shadowReady: false, image: null,
    };
    window.__park = this.debug;
    this.scene.background = new THREE.Color('#dce4d8');
    for (const v of o.proyecto.vistas) {
      if (v.tipo !== 'direccion') continue;
      const dir = new THREE.Vector3().fromArray(v.datos.direccion as number[]).normalize();
      this.direcciones.set(v.clave, { dir, cenital: Boolean(v.datos.cenital) });
    }
    this.canvas.tabIndex = -1;
    this.canvas.setAttribute('aria-label', 'Modelo 3D interactivo');
    this.canvas.setAttribute('aria-describedby', 'interaccion teclado');
    o.escenario.prepend(this.canvas);
  }

  get listo() {
    return this.estado.fase === 'listo' || this.estado.fase === 'completo';
  }

  // ───────────────────────── estado compartido ─────────────────────────

  private emitir(cambios: Partial<Snapshot>) {
    if (this.destruido) return;
    this.estado = { ...this.estado, ...cambios };
    const d = this.debug;
    d.ready = this.listo;
    d.status = this.estado.fase === 'error' ? 'error' : this.listo ? 'ready' : 'loading';
    d.error = this.estado.error;
    d.cameraMode = this.estado.vista;
    this.o.alCambiar(this.estado);
  }

  private fallar(titulo: string, detalle: string, error: unknown) {
    this.detenerRender();
    if (this.controls) this.controls.enabled = false;
    this.emitir({ fase: 'error', rotulo: 'Visor no disponible', titulo, detalle, progreso: null, error: String((error as Error)?.message || error) });
    console.error('[Visor 3D]', error);
  }

  private escuchar<K extends keyof HTMLElementEventMap>(el: HTMLElement | Document | Window, tipo: K | string, fn: (e: never) => void) {
    el.addEventListener(tipo, fn as EventListener);
    this.limpiezas.push(() => el.removeEventListener(tipo, fn as EventListener));
  }

  // ───────────────────────── arranque y cierre ─────────────────────────

  async iniciar() {
    try {
      const dpr = window.devicePixelRatio || 1;
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        // En pantallas de alta densidad el suavizado casi no se nota y cuesta mucho en celulares.
        antialias: !this.liviana || dpr < 2,
        alpha: false,
        powerPreference: 'high-performance',
      });
    } catch (error) {
      this.fallar('No se pudo abrir el visor 3D', 'Comprueba que el navegador tenga WebGL y la aceleración gráfica activados.', error);
      return;
    }
    const r = this.renderer;
    // Menos píxeles por dibujar en la versión ligera (la diferencia en un celular apenas se ve).
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.calidad === 'liviana' ? 1.25 : 1.5));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.AgXToneMapping;
    r.toneMappingExposure = 1;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;

    this.escuchar(this.canvas, 'webglcontextlost', (e: Event) => {
      e.preventDefault();
      this.fallar('Se interrumpió el visor', 'El navegador perdió el acceso a WebGL. Recarga la página.', new Error('Contexto WebGL perdido'));
    });

    const c = new OrbitControls(this.camera, this.canvas);
    this.controls = c;
    c.enabled = false;
    c.enableDamping = false;
    c.mouseButtons.LEFT = THREE.MOUSE.PAN;
    c.touches.ONE = THREE.TOUCH.PAN;
    c.touches.TWO = THREE.TOUCH.DOLLY_PAN;
    c.addEventListener('start', () => { this.dirty = true; });
    c.addEventListener('change', () => {
      this.registrarCamara();
      this.actualizarFocoLuces();
      this.pedirRender();
      this.programarAjusteSombra();
    });

    this.sun.castShadow = this.estado.sombras;
    this.sun.shadow.autoUpdate = false;
    this.sun.shadow.mapSize.setScalar(matchMedia('(pointer: coarse)').matches ? 1024 : 2048);
    Object.assign(this.sun.shadow.camera, { left: -255, right: 255, top: 245, bottom: -245, near: 10, far: 620 });
    this.sun.shadow.camera.updateProjectionMatrix();
    this.sun.shadow.bias = -0.0002;
    this.scene.add(this.fill, this.sun, this.sun.target);
    if (this.captura) window.__parkDebug = { THREE, scene: this.scene, renderer: r, sun: this.sun, camera: this.camera, motor: this };
    this.aplicarSol(this.estado.hora, true);

    const { proyecto } = this.o;
    const cielo = proyecto.cielo_url
      ? new HDRLoader().loadAsync(proyecto.cielo_url).then(texture => {
          if (this.destruido) return texture.dispose();
          texture.mapping = THREE.EquirectangularReflectionMapping;
          this.scene.environment = texture;
          this.debug.environment = 'hdr';
          this.aplicarSol(this.estado.hora, true);
        }).catch(error => {
          this.debug.environment = 'fallback';
          console.warn('Cielo HDR no disponible; se usa iluminación de respaldo.', error);
        })
      : Promise.resolve();

    this.redimensionar();
    const ro = new ResizeObserver(() => this.redimensionar());
    ro.observe(this.o.escenario);
    this.limpiezas.push(() => ro.disconnect());
    this.escuchar(document, 'visibilitychange', () => (document.hidden ? this.detenerRender() : this.pedirRender()));
    this.escuchar(this.canvas, 'pointerdown', (e: PointerEvent) => {
      if (this.listo && e.pointerType === 'mouse') this.canvas.focus({ preventScroll: true });
    });
    this.escuchar(this.canvas, 'keydown', (e: KeyboardEvent) => this.teclado(e));
    // Un clic (sin arrastrar) en modo edición pone, selecciona o mueve una luz.
    this.escuchar(this.canvas, 'pointerdown', (e: PointerEvent) => {
      this.toque = e.isPrimary ? { x: e.clientX, y: e.clientY, t: performance.now() } : null;
    });
    this.escuchar(this.canvas, 'pointerup', (e: PointerEvent) => {
      const t = this.toque;
      this.toque = null;
      if (!t || !this.estado.edicion || !this.listo) return;
      if (Math.hypot(e.clientX - t.x, e.clientY - t.y) > 6 || performance.now() - t.t > 600) return;
      this.clicEdicion(e.clientX, e.clientY);
    });

    const base = proyecto.capas.find(capa => capa.base) ?? proyecto.capas[0];
    if (!base) {
      this.fallar('El proyecto no tiene modelos', 'Agrega al menos un archivo GLB al proyecto.', new Error('Sin capas'));
      return;
    }
    this.emitir({ detalle: 'Descargando el modelo con texturas…', progreso: 0 });
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    // Versión completa: primero se muestra la base ligera (unas 5 veces más chica) para poder
    // mirar el proyecto en segundos, y la base completa la reemplaza apenas termina de bajar.
    const previa = this.calidad === 'completa' && base.url_liviana ? base.url_liviana : null;
    try {
      let ultimo = -1;
      this.debug.calidad = this.calidad;
      this.debug.previa = Boolean(previa);
      const gltf = await loader.loadAsync(previa ?? urlCapa(base, this.calidad), ev => {
        if (this.destruido || this.estado.fase === 'error' || !ev.lengthComputable || !ev.total) return;
        const p = Math.min(100, Math.floor((100 * ev.loaded) / ev.total));
        if (p === ultimo) return;
        ultimo = p;
        this.emitir({ progreso: p, detalle: p === 100 ? 'Preparando el modelo 3D…' : `Descargando el modelo… ${p} %` });
      });
      if (this.destruido || this.estado.fase === 'error') return;
      const bounds = new THREE.Box3().setFromObject(gltf.scene);
      if (bounds.isEmpty()) throw new Error('El modelo no tiene geometría visible');
      bounds.getSize(this.extent).multiplyScalar(0.5);
      this.sueloY = bounds.min.y;
      this.radius = this.extent.length();
      if (!Number.isFinite(this.radius) || this.radius <= 0) throw new Error('Los límites del modelo no son válidos');

      const pivot = new THREE.Group();
      pivot.position.copy(bounds.getCenter(new THREE.Vector3())).negate();
      pivot.add(gltf.scene);
      this.scene.add(pivot);
      this.prepararAcabados(gltf.scene);
      this.pivot = pivot;
      pivot.add(this.luces.grupo);
      this.luces.fijar(this.estado.luces);
      pivot.updateMatrixWorld(true);

      // Vistas que dependen del modelo: posiciones fijas y cámaras exportadas desde Blender.
      for (const v of proyecto.vistas) {
        if (v.tipo === 'fija') {
          this.encuadres.set(v.clave, {
            position: new THREE.Vector3().fromArray(v.datos.posicion as number[]).add(pivot.position),
            target: new THREE.Vector3().fromArray(v.datos.objetivo as number[]).add(pivot.position),
          });
        } else if (v.tipo === 'camara_gltf') {
          const cam = gltf.cameras.find(x => x.name === v.datos.camara);
          if (!cam) continue;
          const objetivo = (cam.userData.target_web ?? cam.parent?.userData.target_web) as number[] | undefined;
          const position = cam.getWorldPosition(new THREE.Vector3());
          // Sin objetivo exportado: se mira hacia donde apunta la cámara de Blender.
          const target = objetivo?.length === 3
            ? new THREE.Vector3().fromArray(objetivo).add(pivot.position)
            : position.clone().addScaledVector(cam.getWorldDirection(new THREE.Vector3()), Math.max(this.radius * 0.3, 5));
          this.encuadres.set(v.clave, { position, target });
        }
      }
      const vistas = proyecto.vistas.map(v => v.clave).filter(k => this.direcciones.has(k) || this.encuadres.has(k));
      this.debug.bounds = { size: this.extent.clone().multiplyScalar(2).toArray(), radius: this.radius };
      this.estado = { ...this.estado, vistas };
      this.setVista(vistas[0] ?? 'orbita');
      await cielo;
      if (this.destruido) return;
      this.controls.enabled = true;
      this.canvas.tabIndex = 0;
      this.emitir({ fase: 'listo', rotulo: 'Modelo listo', progreso: null });
      this.dibujar();
      void this.cargarCapas(loader, pivot, previa ? { capa: base, escena: gltf.scene } : null);
    } catch (error) {
      if (!this.destruido && this.estado.fase !== 'error') {
        this.fallar('No se pudo cargar el proyecto', 'El modelo base no se pudo descargar o está dañado.', error);
      }
    }
  }

  /**
   * Capas adicionales (y la base completa si se mostró la vista previa), después de mostrar la base.
   * Se piden de a dos: mientras una se procesa, la siguiente ya se está descargando, y no se espera
   * la demora inicial de cada petición una tras otra.
   */
  private async cargarCapas(loader: GLTFLoader, pivot: THREE.Group, previa: { capa: CapaApi; escena: THREE.Object3D } | null) {
    const capas = this.o.proyecto.capas.filter(c => !c.base);
    const layers: Record<string, string> = {};
    this.debug.layers = layers;
    let hechas = 0;
    const total = capas.length + (previa ? 1 : 0);
    const rotulo = () => (hechas < total ? `Agregando capas · ${hechas}/${total}` : undefined);

    const baseCompleta = async () => {
      if (!previa) return;
      layers.base = 'loading';
      this.emitir({ rotulo: 'Cargando el detalle completo…' });
      try {
        const gltf = await loader.loadAsync(urlCapa(previa.capa, this.calidad));
        if (this.destruido) return;
        pivot.add(gltf.scene);
        this.prepararAcabados(gltf.scene);
        pivot.remove(previa.escena);
        liberar(previa.escena);
        layers.base = 'ok';
        this.pedirRender();
      } catch (error) {
        // Se queda la base ligera: el proyecto sigue viéndose.
        layers.base = 'error';
        console.warn('No se pudo cargar la base completa; se mantiene la ligera', error);
      }
      hechas++;
    };

    const cargar = async (capa: CapaApi) => {
      if (this.destruido || this.estado.fase === 'error') return;
      layers[capa.clave] = 'loading';
      this.actualizarCapa(capa.clave, { estado: 'cargando' }, rotulo());
      try {
        const gltf = await loader.loadAsync(urlCapa(capa, this.calidad));
        if (this.destruido) return;
        gltf.scene.name = `capa-${capa.clave}`;
        gltf.scene.visible = this.estado.capas.find(c => c.clave === capa.clave)?.visible ?? true;
        pivot.add(gltf.scene);
        this.prepararAcabados(gltf.scene);
        this.objetosCapa.set(capa.clave, gltf.scene);
        layers[capa.clave] = 'ok';
        hechas++;
        this.actualizarCapa(capa.clave, { estado: 'ok' }, rotulo());
        this.pedirRender();
      } catch (error) {
        layers[capa.clave] = 'error';
        hechas++;
        this.actualizarCapa(capa.clave, { estado: 'error' });
        console.warn(`No se pudo cargar la capa ${capa.clave}`, error);
      }
    };

    const trabajos: (() => Promise<void>)[] = [baseCompleta, ...capas.map(c => () => cargar(c))];
    const SIMULTANEAS = 2;
    await Promise.all(Array.from({ length: SIMULTANEAS }, async () => {
      for (let t = trabajos.shift(); t; t = trabajos.shift()) {
        if (this.destruido || this.estado.fase === 'error') return;
        await t();
      }
    }));
    if (this.destruido) return;
    const fallidas = capas.filter(c => layers[c.clave] === 'error').length;
    this.debug.complete = fallidas === 0 && layers.base !== 'error';
    this.emitir({ fase: 'completo', rotulo: fallidas ? `Proyecto cargado · ${fallidas} capa(s) sin cargar` : 'Proyecto completo' });
  }

  private actualizarCapa(clave: string, cambios: Partial<EstadoCapa>, rotulo?: string) {
    const capas = this.estado.capas.map(c => (c.clave === clave ? { ...c, ...cambios } : c));
    this.emitir(rotulo ? { capas, rotulo } : { capas });
  }

  destruir() {
    this.destruido = true;
    this.detenerRender();
    clearTimeout(this.sunTimer);
    clearTimeout(this.fitTimer);
    this.limpiezas.splice(0).forEach(fn => fn());
    this.controls?.dispose();
    this.scene.traverse(obj => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry?.dispose();
      for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        for (const value of Object.values(mat)) if (value instanceof THREE.Texture) value.dispose();
        mat.dispose();
      }
    });
    this.scene.environment?.dispose();
    this.relieves.forEach(t => t.dispose());
    this.luces.destruir();
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
    this.canvas.remove();
    if (window.__park === this.debug) delete window.__park;
    if (window.__parkDebug?.motor === this) delete window.__parkDebug;
  }

  // ───────────────────────── render bajo demanda ─────────────────────────

  private dibujar() {
    if (!this.renderer) return;
    this.renderer.render(this.scene, this.camera);
    this.debug.shadowReady = Boolean(this.sun.castShadow && this.sun.shadow.map);
    if (this.captura) this.debug.image = this.canvas.toDataURL('image/jpeg', 0.9);
    this.debug.render.frames += 1;
    this.debug.calls = this.renderer.info.render.calls;
    const triangulos = this.renderer.info.render.triangles;
    if (this.debug.render.triangles !== triangulos) {
      this.debug.render.triangles = triangulos;
      this.emitir({ triangulos });
    }
  }

  private tick = () => {
    this.frameId = 0;
    if (!this.listo || this.destruido) return;
    try {
      this.dibujar();
      this.debug.render.active = false;
    } catch (error) {
      this.fallar('Se interrumpió el visor', 'Recarga la página para volver a abrir el modelo.', error);
    }
  };

  private pedirRender() {
    if (!this.listo || this.frameId || this.destruido) return;
    this.debug.render.active = true;
    if (document.hidden) this.tick();
    else this.frameId = requestAnimationFrame(this.tick);
  }

  private detenerRender() {
    cancelAnimationFrame(this.frameId);
    this.frameId = 0;
    this.debug.render.active = false;
  }

  private redimensionar() {
    const w = this.o.escenario.clientWidth;
    const h = this.o.escenario.clientHeight;
    if (!w || !h || (w === this.ancho && h === this.alto) || !this.renderer) return;
    this.ancho = w;
    this.alto = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    if (this.radius && !this.dirty) this.setVista(this.estado.vista);
    this.pedirRender();
  }

  // ───────────────────────── cámara ─────────────────────────

  private registrarCamara() {
    const c = this.controls!;
    this.debug.camera = { position: this.camera.position.toArray(), target: c.target.toArray() };
    const ejes = this.o.ejes();
    this.t.inv.copy(this.camera.quaternion).invert();
    ejes.forEach((el, i) => {
      if (!el) return;
      const p = this.t.proj.set(0, 0, 0).setComponent(i, 1).applyQuaternion(this.t.inv);
      const x = 36 + p.x * 23;
      const y = 36 - p.y * 23;
      const [line, circle, label] = Array.from(el.children);
      line.setAttribute('x2', String(x)); line.setAttribute('y2', String(y));
      circle.setAttribute('cx', String(x)); circle.setAttribute('cy', String(y));
      label.setAttribute('x', String(x)); label.setAttribute('y', String(y));
      el.setAttribute('opacity', p.z < -0.2 ? '.62' : '1');
    });
  }

  /** Distancia para que las 8 esquinas del modelo quepan en pantalla. */
  private distanciaEncuadre(direccion: THREE.Vector3) {
    const right = new THREE.Vector3().crossVectors(Y, direccion).normalize();
    const up = new THREE.Vector3().crossVectors(direccion, right).normalize();
    const tanY = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));
    const tanX = tanY * this.camera.aspect;
    const punto = new THREE.Vector3();
    let distancia = this.radius * 0.2;
    for (const x of [-this.extent.x, this.extent.x])
      for (const y of [-this.extent.y, this.extent.y])
        for (const z of [-this.extent.z, this.extent.z]) {
          punto.set(x, y, z);
          const proyectada = Math.max(Math.abs(punto.dot(right)) / tanX, Math.abs(punto.dot(up)) / tanY);
          distancia = Math.max(distancia, punto.dot(direccion) + proyectada * 1.17);
        }
    return distancia;
  }

  setVista(clave: string) {
    const c = this.controls;
    if (!c || !this.radius) return;
    const cerca = this.encuadres.get(clave);
    const dir = this.direcciones.get(clave) ?? { dir: DIRECCION_DEFECTO, cenital: false };
    const cenital = !cerca && dir.cenital;
    const distancia = cerca ? cerca.position.distanceTo(cerca.target) : this.distanciaEncuadre(dir.dir);
    this.dirty = false;
    const polarCenital = dir.dir.angleTo(Y);
    c.minPolarAngle = cenital ? polarCenital : 0.001;
    c.maxPolarAngle = cenital ? polarCenital : Math.PI / 2 - 0.025;
    c.minDistance = cerca ? 4 : this.radius * 0.075;
    c.maxDistance = Math.max(distancia * 3, this.radius * 8);
    this.camera.near = this.radius * 0.001;
    this.camera.far = c.maxDistance + this.radius * 5;
    this.camera.updateProjectionMatrix();
    if (cerca) {
      c.target.copy(cerca.target);
      this.camera.position.copy(cerca.position);
    } else {
      c.target.set(0, 0, 0);
      this.camera.position.copy(dir.dir).multiplyScalar(distancia);
    }
    c.update();
    this.registrarCamara();
    this.emitir({ vista: clave });
    this.pedirRender();
  }

  zoom(factor: number) {
    const c = this.controls;
    if (!c || !this.listo) return;
    this.dirty = true;
    const local = this.t.local.copy(this.camera.position).sub(c.target);
    const distancia = THREE.MathUtils.clamp(local.length() * factor, c.minDistance, c.maxDistance);
    this.camera.position.copy(c.target).add(local.setLength(distancia));
    c.update();
  }

  private moverCentro(x: number, z: number) {
    const c = this.controls!;
    this.dirty = true;
    const { right, forward, shift } = this.t;
    right.setFromMatrixColumn(this.camera.matrixWorld, 0).setY(0).normalize();
    forward.crossVectors(Y, right);
    const paso = THREE.MathUtils.clamp(this.camera.position.distanceTo(c.target) * 0.055, 0.4, 35);
    shift.copy(right).multiplyScalar(x * paso).addScaledVector(forward, z * paso);
    c.target.add(shift);
    this.camera.position.add(shift);
    c.update();
  }

  /** Giro desde la esfera flotante. Si estaba en vista cenital, se libera la inclinación. */
  orbitar(azimut: number, polar: number) {
    const c = this.controls;
    if (!c || !this.listo) return;
    if (c.minPolarAngle === c.maxPolarAngle) {
      c.minPolarAngle = 0.001;
      c.maxPolarAngle = Math.PI / 2 - 0.025;
      const libre = this.estado.vistas.find(k => this.direcciones.has(k) && !this.direcciones.get(k)!.cenital);
      if (libre) this.emitir({ vista: libre });
    }
    this.girar(azimut, polar);
  }

  private girar(azimut: number, polar: number) {
    const c = this.controls!;
    if (!azimut && c.minPolarAngle === c.maxPolarAngle) return;
    this.dirty = true;
    const { local, sph } = this.t;
    sph.setFromVector3(local.copy(this.camera.position).sub(c.target));
    sph.theta += azimut;
    sph.phi = THREE.MathUtils.clamp(sph.phi + polar, c.minPolarAngle, c.maxPolarAngle);
    this.camera.position.copy(c.target).add(local.setFromSpherical(sph));
    c.update();
  }

  private teclado(e: KeyboardEvent) {
    if (!this.listo || e.altKey || e.ctrlKey || e.metaKey) return;
    switch (e.key) {
      case 'ArrowLeft': e.shiftKey ? this.girar(0.12, 0) : this.moverCentro(-1, 0); break;
      case 'ArrowRight': e.shiftKey ? this.girar(-0.12, 0) : this.moverCentro(1, 0); break;
      case 'ArrowUp': e.shiftKey ? this.girar(0, -0.12) : this.moverCentro(0, 1); break;
      case 'ArrowDown': e.shiftKey ? this.girar(0, 0.12) : this.moverCentro(0, -1); break;
      case '+': case '=': this.zoom(0.8); break;
      case '-': this.zoom(1.25); break;
      case 'Home': this.setVista(this.estado.vistas[0]); break;
      default: return;
    }
    e.preventDefault();
  }

  // ───────────────────────── sol y sombras ─────────────────────────

  /** Mueve el sol. Durante el arrastre las sombras se recalculan como mucho cada 120 ms. */
  setHora(hora: number, final = false) {
    this.aplicarSol(hora, final);
  }

  private aplicarSol(hora: number, final: boolean) {
    this.sunDir.fromArray(direccionSol(hora));
    const altura = this.sunDir.y;
    const luz = luzSegunAltura(altura, Boolean(this.scene.environment));
    const noche = nivelNoche(hora);
    this.ajustarSombra();
    this.sun.color.copy(SOL_MEDIODIA).lerp(SOL_BAJO, luz.calidez);
    this.sun.intensity = luz.sol * (1 - noche);
    this.sun.visible = noche < 0.98; // de noche no se calcula la sombra del sol
    this.fill.intensity = THREE.MathUtils.lerp(luz.relleno, 0.1, noche);
    this.fill.color.copy(RELLENO_DIA).lerp(LUNA, noche);
    this.fill.groundColor.copy(SUELO_DIA).lerp(SUELO_NOCHE, noche);
    this.scene.environmentIntensity = luz.entorno * (1 - 0.9 * noche);
    (this.scene.background as THREE.Color).copy(CIELO_MEDIODIA).lerp(CIELO_BAJO, luz.calidez).lerp(CIELO_NOCHE, noche);
    this.luces.setNoche(noche);
    if (noche !== this.estado.noche) this.emitir({ noche });
    this.debug.sun = { hour: hora, elevation: elevacionGrados(altura), night: noche };
    clearTimeout(this.sunTimer);
    const refrescar = () => {
      this.sun.shadow.needsUpdate = true;
      this.lastShadow = performance.now();
      this.pedirRender();
    };
    if (final || performance.now() - this.lastShadow > 120) refrescar();
    else this.sunTimer = window.setTimeout(refrescar, 130);
    if (hora !== this.estado.hora) this.emitir({ hora });
    this.pedirRender();
  }

  /** El mapa de sombras cubre solo la zona que se mira: sombras más nítidas al acercarse. */
  private ajustarSombra() {
    const c = this.controls;
    if (!c) return;
    const mitad = THREE.MathUtils.clamp(this.camera.position.distanceTo(c.target) * 1.1, 45, 255);
    this.sun.target.position.copy(c.target);
    this.sun.position.copy(c.target).addScaledVector(this.sunDir, 285);
    Object.assign(this.sun.shadow.camera, { left: -mitad, right: mitad, top: mitad, bottom: -mitad });
    this.sun.shadow.camera.updateProjectionMatrix();
    this.sun.shadow.normalBias = 0.03 + (0.13 * mitad) / 255;
    this.sun.target.updateMatrixWorld();
  }

  private programarAjusteSombra() {
    clearTimeout(this.fitTimer);
    this.fitTimer = window.setTimeout(() => {
      this.ajustarSombra();
      this.sun.shadow.needsUpdate = true;
      this.pedirRender();
    }, 160);
  }

  alternarSombras() {
    this.sun.castShadow = !this.sun.castShadow;
    this.sun.shadow.needsUpdate = true;
    this.emitir({ sombras: this.sun.castShadow });
    this.pedirRender();
  }

  /** Muestra u oculta todas las capas ya cargadas. */
  mostrarCapas(visible: boolean) {
    for (const obj of this.objetosCapa.values()) obj.visible = visible;
    this.sun.shadow.needsUpdate = true;
    const capas = this.estado.capas.map(c => (this.objetosCapa.has(c.clave) ? { ...c, visible } : c));
    this.emitir({ capas });
    this.pedirRender();
  }

  alternarCapa(clave: string) {
    const obj = this.objetosCapa.get(clave);
    if (!obj) return;
    obj.visible = !obj.visible;
    this.sun.shadow.needsUpdate = true;
    this.actualizarCapa(clave, { visible: obj.visible });
    this.pedirRender();
  }

  // ───────────────────────── luces artificiales ─────────────────────────

  private emitirLuces(cambios: Partial<Snapshot> = {}, cambiadas = true) {
    this.emitir({ luces: this.luces.lista, lucesCambiadas: cambiadas || this.estado.lucesCambiadas, ...cambios });
    this.pedirRender();
  }

  private actualizarFocoLuces() {
    if (!this.pivot || !this.controls) return;
    this.luces.setFoco(this.pivot.worldToLocal(this.t.local.copy(this.controls.target)));
  }

  setEdicion(activa: boolean) {
    this.luces.setEdicion(activa);
    if (!activa) this.luces.seleccionar(null);
    this.canvas.style.cursor = activa ? 'crosshair' : '';
    // Al abrir el editor sin luces, se empieza directamente en modo agregar.
    const colocando = activa && this.luces.lista.length === 0 ? 'agregar' : null;
    this.emitir({ edicion: activa, colocando, seleccionada: activa ? this.estado.seleccionada : null });
    this.pedirRender();
  }

  seleccionarLuz(id: string | null) {
    this.luces.seleccionar(id);
    this.emitir({ seleccionada: id, colocando: this.estado.colocando === 'agregar' ? 'agregar' : null });
    this.pedirRender();
  }

  /** Activa o desactiva el modo «agregar luces» (cada toque en el modelo pone una). */
  modoAgregar(activo?: boolean) {
    const nuevo = activo ?? this.estado.colocando !== 'agregar';
    this.emitir({ colocando: nuevo ? 'agregar' : null });
  }

  actualizarLuz(id: string, cambios: Partial<Luz>) {
    this.luces.actualizar(id, cambios);
    this.emitirLuces();
  }

  eliminarLuz(id: string) {
    this.luces.eliminar(id);
    const colocando = this.estado.colocando === 'agregar' ? 'agregar' : null;
    this.emitirLuces({ seleccionada: this.estado.seleccionada === id ? null : this.estado.seleccionada, colocando });
  }

  /** Borra todas las luces (hay que guardar para que quede en el servidor). */
  eliminarTodas() {
    for (const l of this.luces.lista) this.luces.eliminar(l.id);
    this.emitirLuces({ seleccionada: null });
  }

  /** El próximo clic sobre el modelo mueve la luz seleccionada. */
  moverLuz() {
    if (this.estado.seleccionada) this.emitir({ colocando: this.estado.colocando === 'mover' ? null : 'mover' });
  }

  /** Después de guardar en el servidor. */
  lucesGuardadas(luces: Luz[]) {
    this.luces.fijar(luces);
    this.luces.seleccionar(this.estado.seleccionada);
    this.emitirLuces({}, false);
    this.emitir({ lucesCambiadas: false });
  }

  /** Lleva la cámara a la luz seleccionada. */
  irALuz(id: string) {
    const luz = this.luces.lista.find(l => l.id === id);
    const c = this.controls;
    if (!luz || !c || !this.pivot) return;
    const destino = this.pivot.localToWorld(new THREE.Vector3().fromArray(luz.posicion));
    const desplazamiento = destino.sub(c.target);
    c.target.add(desplazamiento);
    this.camera.position.add(desplazamiento);
    this.dirty = true;
    c.update();
  }

  private clicEdicion(x: number, y: number) {
    if (!this.pivot) return;
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const modo = this.estado.colocando;
    if (modo !== 'mover') {
      const agarre = this.raycaster.intersectObjects(this.luces.objetosSeleccionables(), false)[0];
      if (agarre) {
        this.seleccionarLuz(agarre.object.userData.luzId as string);
        return;
      }
    }
    // Sin modo activo, un toque solo selecciona (así arrastrar o tocar sin querer no crea luces).
    if (!modo) return;
    const objetivos = this.pivot.children.filter(o => o !== this.luces.grupo && o.visible);
    const golpe = this.raycaster.intersectObjects(objetivos, true).find(i => {
      for (let o: THREE.Object3D | null = i.object; o; o = o.parent) if (!o.visible) return false;
      return (i.object as THREE.Mesh).isMesh;
    });
    let p: THREE.Vector3;
    if (golpe) {
      p = this.pivot.worldToLocal(golpe.point.clone());
    } else {
      // No dio contra el modelo (cielo, hueco): se usa el plano del piso.
      const plano = new THREE.Plane(Y, -(this.sueloY + this.pivot.position.y));
      const punto = this.raycaster.ray.intersectPlane(plano, new THREE.Vector3());
      if (!punto || punto.distanceTo(this.camera.position) > this.camera.far) return;
      p = this.pivot.worldToLocal(punto);
    }
    p.y += ALTURA_LUZ;
    const posicion = p.toArray().map(v => Math.round(v * 1000) / 1000) as [number, number, number];
    const sel = this.estado.seleccionada;
    if (this.estado.colocando === 'mover' && sel) {
      this.luces.actualizar(sel, { posicion });
      this.emitirLuces({ colocando: null });
      return;
    }
    const usados = new Set(this.luces.lista.map(l => l.nombre));
    let n = this.luces.lista.length + 1;
    while (usados.has(`Farol ${n}`)) n += 1;
    const luz: Luz = {
      id: nuevaId(),
      nombre: `Farol ${n}`,
      posicion,
      color: '#ffcf8a',
      intensidad: 60,
      alcance: 10,
      canal: null,
      origen: 'usuario',
    };
    this.luces.agregar(luz);
    this.luces.seleccionar(luz.id);
    this.emitirLuces({ seleccionada: luz.id });
  }

  // ───────────────────────── materiales ─────────────────────────

  /** Textura de ruido para dar relieve a terreno, caucho y madera. */
  private relieve(repeticion: number) {
    const existente = this.relieves.get(repeticion);
    if (existente) return existente;
    if (!this.bumpTile) {
      this.bumpTile = document.createElement('canvas');
      this.bumpTile.width = this.bumpTile.height = 128;
      const ctx = this.bumpTile.getContext('2d')!;
      const pixels = ctx.createImageData(128, 128);
      let semilla = 314159;
      for (let i = 0; i < pixels.data.length; i += 4) {
        semilla = (Math.imul(semilla, 1664525) + 1013904223) >>> 0;
        pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = 72 + (semilla >>> 25);
        pixels.data[i + 3] = 255;
      }
      ctx.putImageData(pixels, 0, 0);
    }
    const textura = new THREE.CanvasTexture(this.bumpTile);
    textura.wrapS = textura.wrapT = THREE.RepeatWrapping;
    textura.repeat.setScalar(repeticion);
    this.relieves.set(repeticion, textura);
    return textura;
  }

  private prepararAcabados(raiz: THREE.Object3D) {
    raiz.traverse(obj => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.receiveShadow = true;
      let padre: THREE.Object3D | null = mesh;
      let denso = false;
      while (padre && padre !== raiz && !denso) {
        denso = DENSOS.test(padre.name.toLowerCase());
        padre = padre.parent;
      }
      mesh.castShadow = !denso && !SIN_SOMBRA.test(mesh.name.toLowerCase());
      // Ligera/media: las copias repetidas (plantas, piedras) no proyectan sombra; es lo que más cuesta.
      if (this.liviana && (mesh as THREE.InstancedMesh).isInstancedMesh) mesh.castShadow = false;
      if (!mesh.geometry.hasAttribute('uv')) return;
      for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        const m = mat as THREE.MeshStandardMaterial;
        const clave = m.name.toLowerCase();
        if (!m.isMeshStandardMaterial || m.normalMap || m.bumpMap || !/terreno|caucho|piso_madera_web/.test(clave)) continue;
        m.bumpMap = this.relieve(clave.includes('terreno') ? 42 : clave.includes('caucho') ? 10 : 2);
        m.bumpScale = clave.includes('terreno') ? 0.026 : 0.018;
        m.needsUpdate = true;
        this.debug.detailMaterials = ((this.debug.detailMaterials as number) || 0) + 1;
      }
    });
    this.sun.shadow.needsUpdate = true;
  }
}
