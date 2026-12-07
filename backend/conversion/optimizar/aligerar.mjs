// Versiones livianas de un proyecto para celulares.
//
//   node aligerar.mjs [--nivel liviana|media] [--presupuesto N] [--textura px] entrada1.glb salida1.glb [entrada2.glb salida2.glb …]
//
// Niveles:
//   liviana: carga en segundos y va fluida en cualquier celular; se nota la simplificación.
//   media:   término medio; ~3 veces más detalle (más copias de plantas, texturas de 2048 px,
//            arquitectura casi intacta) y conserva los acabados de los materiales.
//
// Se pasan TODAS las capas del proyecto juntas: el presupuesto de triángulos es para el proyecto
// completo (todas las capas visibles) y se reparte donde más pesa.
//
// Qué hace, de menos a más agresivo:
//   1. Texturas en WebP: color a máx. 1024 px; relieve, brillo y metal a 512 px (menos memoria de GPU).
//   2. Objetos únicos: simplificación que respeta la forma (error ≤ 1 % del objeto); las piezas sueltas
//      más pequeñas que ese error (pernos, florecitas) se quitan. Luego se unen por material para pasar
//      de miles de objetos a cientos de dibujos.
//   3. Objetos repetidos (plantas, piedras, personas): primero se simplifica cada copia; si aun así
//      no cabe en el presupuesto, se ralean las copias (menos densidad, misma variedad).
//      Los grupos con pocas copias (árboles grandes) nunca se ralean.
//   4. Los grupos repetidos se parten en zonas, para que el celular no dibuje lo que no está en pantalla.
//   5. Materiales sencillos: sin transmisión (obliga a dibujar la escena dos veces), barniz, terciopelo,
//      anisotropía ni reflejo especular aparte. Hojas/flores con transmisión quedan opacas; vidrio,
//      policarbonato y agua pasan a transparencia simple. Hojas con alfa en la textura usan «recorte»
//      (alpha mask): se dibujan una sola vez y sin ordenar.
//
// Imprime un JSON por capa con antes/después y uno final con el resumen.
import { statSync } from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshGPUInstancing } from '@gltf-transform/extensions';
import {
  clearNodeParent, compactPrimitive, dedup, dequantize, join, meshopt, prune, textureCompress, weld,
} from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';

// ───────────────────────── argumentos ─────────────────────────
const args = process.argv.slice(2);
const opcion = (nombre, defecto) => {
  const i = args.indexOf(nombre);
  if (i < 0) return defecto;
  const v = Number(args[i + 1]);
  args.splice(i, 2);
  return Number.isFinite(v) && v > 0 ? v : defecto;
};
const NIVELES = {
  liviana: {
    presupuesto: 2_500_000, textura: 1024, minTrisCopia: 16, minRatioUnico: 0.15, errorForma: 0.01,
    // Copias mínimas que se conservan según cuántas haya (grava, pasto, flores, arbustos, pocas).
    ralear: [[20000, 0.1], [1000, 0.18], [100, 0.25], [20, 0.5]], materialesSimples: true,
  },
  media: {
    presupuesto: 8_000_000, textura: 2048, minTrisCopia: 60, minRatioUnico: 0.35, errorForma: 0.003,
    // La grava/pasto suelto (>20 000 copias) casi no se ve de lejos: se ralea como en la liviana.
    ralear: [[20000, 0.12], [1000, 0.4], [100, 0.5], [20, 0.75]], materialesSimples: false,
  },
};
const iNivel = args.indexOf('--nivel');
const nombreNivel = iNivel >= 0 ? args.splice(iNivel, 2)[1] : 'liviana';
const NIVEL = NIVELES[nombreNivel];
if (!NIVEL) {
  console.error(`nivel desconocido: ${nombreNivel} (usa ${Object.keys(NIVELES).join(' o ')})`);
  process.exit(2);
}
const PRESUPUESTO = opcion('--presupuesto', NIVEL.presupuesto);
const TEXTURA = opcion('--textura', NIVEL.textura);
const TEXTURA_DETALLE = Math.max(256, Math.round(TEXTURA / 2)); // normal, rugosidad, metal, oclusión
if (args.length < 2 || args.length % 2) {
  console.error('uso: node aligerar.mjs [--presupuesto N] [--textura px] entrada.glb salida.glb [...]');
  process.exit(2);
}
const pares = [];
for (let i = 0; i < args.length; i += 2) pares.push([args[i], args[i + 1]]);

// Límites de lo que se puede sacrificar.
const MIN_TRIS_COPIA = NIVEL.minTrisCopia;   // una copia nunca baja de esta cantidad de triángulos
const MIN_RATIO_UNICO = NIVEL.minRatioUnico; // fracción mínima que conserva un objeto único
const UNICO_SIN_TOCAR = 3000; // objetos únicos de menos triángulos no se simplifican
const ERROR_FORMA = NIVEL.errorForma;        // error máx. como fracción del tamaño del objeto
const COPIAS_POR_ZONA = 400;
const MAX_ZONAS = 16;

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

// ───────────────────────── medición ─────────────────────────
const trisPrimitiva = p => {
  if (p.getMode() !== 4) return 0; // solo TRIANGLES
  const idx = p.getIndices();
  return (idx ? idx.getCount() : p.getAttribute('POSITION')?.getCount() ?? 0) / 3;
};
const trisMalla = m => m.listPrimitives().reduce((s, p) => s + trisPrimitiva(p), 0);
const copiasNodo = n => n.getExtension('EXT_mesh_gpu_instancing')?.getAttribute('TRANSLATION')?.getCount() ?? 1;

/** Grupos = mallas, con sus copias sumadas entre todos los nodos que las usan. */
function grupos(doc) {
  const porMalla = new Map();
  for (const n of doc.getRoot().listNodes()) {
    const m = n.getMesh();
    if (!m) continue;
    const g = porMalla.get(m) ?? { malla: m, t: trisMalla(m), k: 0, instanciada: false };
    g.k += copiasNodo(n);
    g.instanciada ||= Boolean(n.getExtension('EXT_mesh_gpu_instancing'));
    porMalla.set(m, g);
  }
  return [...porMalla.values()].filter(g => g.t > 0);
}

/** Cuánto se reduce un grupo con un tope C de triángulos efectivos por grupo. */
function plan(g, C) {
  const E = g.t * g.k;
  const x = Math.min(1, C / E);
  if (x >= 1) return { s: 1, f: 1, E };
  if (!g.instanciada || g.k < 3) {
    if (g.t < UNICO_SIN_TOCAR) return { s: 1, f: 1, E };
    const s = Math.max(MIN_RATIO_UNICO, x);
    return { s, f: 1, E: E * s };
  }
  // Repetidos: se prefiere simplificar cada copia antes que quitar copias.
  // Objetos diminutos y muy numerosos (piedritas) pueden quedar en muy pocos triángulos.
  const minTris = g.k > 20000 ? Math.min(MIN_TRIS_COPIA, 16) : MIN_TRIS_COPIA;
  const sMin = Math.min(1, Math.max(minTris / g.t, 0.01));
  // Muchísimas copias (grava, pasto): se pueden ralear más; árboles y pocas copias, nunca.
  const fMin = NIVEL.ralear.find(([desde]) => g.k > desde)?.[1] ?? 1;
  const s = Math.max(sMin, Math.pow(x, 0.65));
  const f = Math.max(fMin, Math.min(1, x / s));
  return { s, f, E: g.t * s * g.k * f };
}

// Pasada 1: medir todo el proyecto y buscar el tope C que cumple el presupuesto.
const medidas = [];
for (const [entrada] of pares) {
  const doc = await io.read(entrada);
  medidas.push(grupos(doc).map(({ t, k, instanciada }) => ({ t, k, instanciada })));
}
const todos = medidas.flat();
const total = C => todos.reduce((s, g) => s + plan(g, C).E, 0);
const antesTotal = total(Infinity);
let C = Infinity;
if (antesTotal > PRESUPUESTO) {
  let lo = 1, hi = Math.max(...todos.map(g => g.t * g.k));
  for (let i = 0; i < 60; i++) {
    const mid = Math.sqrt(lo * hi);
    if (total(mid) > PRESUPUESTO) hi = mid; else lo = mid;
  }
  C = lo;
}

// ───────────────────────── reducción ─────────────────────────
const nuevoIndice = (doc, arr, buffer) => {
  let max = 0;
  for (let i = 0; i < arr.length; i++) if (arr[i] > max) max = arr[i];
  return doc.createAccessor().setType('SCALAR').setBuffer(buffer).setArray(max < 65535 ? new Uint16Array(arr) : new Uint32Array(arr));
};

/** Simplificación «a lo bruto» (no respeta la topología): para copias lejanas y pequeñas como hojas o piedras. */
function simplificarBruto(doc, prim, ratio, buffer) {
  const pos = prim.getAttribute('POSITION');
  const idx = prim.getIndices();
  if (!pos || !idx) return;
  const posiciones = pos.getArray() instanceof Float32Array ? pos.getArray() : Float32Array.from(pos.getArray());
  const indices = Uint32Array.from(idx.getArray());
  const objetivo = Math.max(3, Math.floor((indices.length / 3) * ratio) * 3);
  if (objetivo >= indices.length) return;
  // Con objetivos muy chicos la versión bruta puede quedar vacía: se va subiendo hasta que quede algo.
  let salida = new Uint32Array(0);
  for (let meta = objetivo; meta < indices.length && !salida.length; meta *= 2) {
    [salida] = MeshoptSimplifier.simplifySloppy(indices, posiciones, 3, null, meta, 1);
  }
  if (!salida.length || salida.length >= indices.length) return;
  prim.setIndices(nuevoIndice(doc, salida, buffer));
  compactPrimitive(prim);
}

/** Simplificación que respeta la forma. 'Prune' quita piezas sueltas más chicas que el error permitido. */
function simplificarForma(doc, prim, ratio, buffer) {
  const pos = prim.getAttribute('POSITION');
  const idx = prim.getIndices();
  if (!pos || !idx) return;
  const posiciones = pos.getArray() instanceof Float32Array ? pos.getArray() : Float32Array.from(pos.getArray());
  const indices = Uint32Array.from(idx.getArray());
  const objetivo = Math.max(3, Math.floor((indices.length / 3) * ratio) * 3);
  let [salida] = MeshoptSimplifier.simplify(indices, posiciones, 3, objetivo, ERROR_FORMA, ['Prune']);
  // Las costuras de UV bloquean la simplificación; si no avanzó, se permite cruzarlas.
  if (salida.length > objetivo * 1.5) {
    const [otra] = MeshoptSimplifier.simplify(indices, posiciones, 3, objetivo, ERROR_FORMA, ['Prune', 'Permissive']);
    if (otra.length < salida.length) salida = otra;
  }
  if (!salida.length || salida.length >= indices.length) return;
  prim.setIndices(nuevoIndice(doc, salida, buffer));
  compactPrimitive(prim);
}

function simplificarMalla(doc, malla, ratio, bruto, buffer) {
  for (const prim of malla.listPrimitives()) {
    if (prim.getMode() !== 4 || !prim.getIndices()) continue;
    const antes = trisPrimitiva(prim);
    if (!bruto) simplificarForma(doc, prim, ratio, buffer);
    // Si la versión que respeta la forma no llegó ni cerca, se usa la bruta (solo en copias repetidas).
    if (bruto || (ratio < 0.5 && trisPrimitiva(prim) > antes * ratio * 2 && malla.__repetida)) {
      simplificarBruto(doc, prim, Math.min(1, (antes * ratio) / Math.max(1, trisPrimitiva(prim))), buffer);
    }
  }
}

const VEGETAL = /veg|hoja|leaf|pasto|grass|flor|flower|bractea|fruto|planta|arbol|tree|cesped|helecho|fern/i;
const EXT_CAROS = ['KHR_materials_clearcoat', 'KHR_materials_sheen', 'KHR_materials_anisotropy', 'KHR_materials_specular',
  'KHR_materials_iridescence', 'KHR_materials_volume', 'KHR_materials_ior', 'KHR_materials_dispersion'];

function simplificarMaterial(mat) {
  const transmision = mat.getExtension('KHR_materials_transmission');
  if (transmision) {
    const t = transmision.getTransmissionFactor();
    mat.setExtension('KHR_materials_transmission', null);
    // Vidrio, policarbonato, agua: transparencia simple. Hojas y flores: opacas (se ven casi igual).
    if (t > 0.05 && !VEGETAL.test(mat.getName()) && !mat.getBaseColorTexture()) {
      const c = mat.getBaseColorFactor();
      mat.setBaseColorFactor([c[0], c[1], c[2], Math.min(c[3], Math.max(0.25, 1 - 0.7 * t))]).setAlphaMode('BLEND');
    }
  }
  // Algunos materiales sacan su color solo del «terciopelo» (sheen) con el color base en negro
  // (p. ej. el pasto del terreno). Al quitarlo, ese color pasa a ser el color base.
  const sheen = mat.getExtension('KHR_materials_sheen');
  if (sheen && NIVEL.materialesSimples) {
    const base = mat.getBaseColorFactor();
    const s = sheen.getSheenColorFactor();
    if (!mat.getBaseColorTexture() && Math.max(base[0], base[1], base[2]) < Math.max(s[0], s[1], s[2])) {
      mat.setBaseColorFactor([s[0], s[1], s[2], 1]);
      const t = sheen.getSheenColorTexture();
      if (t) mat.setBaseColorTexture(t);
    }
  }
  if (NIVEL.materialesSimples) for (const nombre of EXT_CAROS) mat.setExtension(nombre, null);
  if (mat.getAlphaMode() === 'BLEND' && mat.getBaseColorTexture()) mat.setAlphaMode('MASK').setAlphaCutoff(0.5);
}

/** Hash estable 0..1 para elegir qué copias quedan (mismo resultado en cada conversión). */
const hash = i => {
  let h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

function tomar(doc, acc, elegidos, buffer) {
  const n = acc.getElementSize();
  const src = acc.getArray();
  const dst = new src.constructor(elegidos.length * n);
  elegidos.forEach((e, j) => { for (let c = 0; c < n; c++) dst[j * n + c] = src[e * n + c]; });
  return doc.createAccessor().setType(acc.getType()).setNormalized(acc.getNormalized()).setBuffer(buffer).setArray(dst);
}

/** Copias del nodo que se conservan, repartidas en zonas (cada zona = un nodo = se descarta si no se ve). */
function ralearYZonificar(doc, nodo, f, buffer, extInst) {
  const inst = nodo.getExtension('EXT_mesh_gpu_instancing');
  const tr = inst.getAttribute('TRANSLATION');
  const k = tr.getCount();
  let elegidos = [];
  for (let i = 0; i < k; i++) if (f >= 1 || hash(i) < f) elegidos.push(i);
  if (!elegidos.length) elegidos = [0];

  const zonas = Math.min(MAX_ZONAS, Math.max(1, Math.round(elegidos.length / COPIAS_POR_ZONA)));
  const lado = Math.ceil(Math.sqrt(zonas));
  const v = [0, 0, 0];
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const e of elegidos) {
    tr.getElement(e, v);
    minX = Math.min(minX, v[0]); maxX = Math.max(maxX, v[0]); minZ = Math.min(minZ, v[2]); maxZ = Math.max(maxZ, v[2]);
  }
  const celdas = new Map();
  for (const e of elegidos) {
    tr.getElement(e, v);
    const cx = lado === 1 ? 0 : Math.min(lado - 1, Math.floor(((v[0] - minX) / (maxX - minX || 1)) * lado));
    const cz = lado === 1 ? 0 : Math.min(lado - 1, Math.floor(((v[2] - minZ) / (maxZ - minZ || 1)) * lado));
    const clave = cx * lado + cz;
    if (!celdas.has(clave)) celdas.set(clave, []);
    celdas.get(clave).push(e);
  }
  const semanticas = inst.listSemantics();
  const padre = nodo.getParentNode();
  const escenas = doc.getRoot().listScenes().filter(s => s.listChildren().includes(nodo));
  let j = 0;
  for (const lista of celdas.values()) {
    const nuevoInst = extInst.createInstancedMesh();
    for (const sem of semanticas) nuevoInst.setAttribute(sem, tomar(doc, inst.getAttribute(sem), lista, buffer));
    const zona = doc.createNode(`${nodo.getName()}_z${j++}`)
      .setMesh(nodo.getMesh())
      .setTranslation(nodo.getTranslation()).setRotation(nodo.getRotation()).setScale(nodo.getScale())
      .setExtension('EXT_mesh_gpu_instancing', nuevoInst);
    if (padre) padre.addChild(zona); else escenas.forEach(s => s.addChild(zona));
  }
  nodo.setMesh(null);
  nodo.setExtension('EXT_mesh_gpu_instancing', null);
  inst.dispose(); // si no, sus datos quedan huérfanos dentro del archivo
  nodo.dispose();
}

// Pasada 2: aplicar el plan a cada capa.
const resumen = { capas: [], antesTris: Math.round(antesTotal), despuesTris: 0, presupuesto: PRESUPUESTO, tope: Number.isFinite(C) ? Math.round(C) : null };
for (const [entrada, salida] of pares) {
  const inicio = Date.now();
  const doc = await io.read(entrada);
  const root = doc.getRoot();
  const buffer = root.listBuffers()[0] ?? doc.createBuffer();
  const extInst = doc.createExtension(EXTMeshGPUInstancing);
  await doc.transform(dequantize());

  const dibujosAntes = root.listNodes().reduce((s, n) => s + (n.getMesh()?.listPrimitives().length ?? 0), 0);
  let despues = 0;
  for (const g of grupos(doc)) {
    const { s, f } = plan(g, C);
    g.malla.__repetida = g.instanciada && g.k >= 3;
    if (s < 0.999) simplificarMalla(doc, g.malla, s, g.malla.__repetida && s < 0.3, buffer);
    const nodos = g.malla.listParents().filter(p => p.propertyType === 'Node');
    for (const n of nodos) {
      if (n.getExtension('EXT_mesh_gpu_instancing') && copiasNodo(n) > 1) ralearYZonificar(doc, n, f, buffer, extInst);
    }
    // Lo que quedó realmente (las simplificaciones no siempre llegan al objetivo).
    const tReal = trisMalla(g.malla);
    const kReal = g.malla.listParents().filter(p => p.propertyType === 'Node').reduce((a, n) => a + copiasNodo(n), 0);
    despues += tReal * kReal;
  }

  for (const mat of root.listMaterials()) simplificarMaterial(mat);

  // Objetos únicos: se sacan de su jerarquía (conservando posición) para unirlos por material.
  for (const n of root.listNodes()) {
    if (n.getMesh() && !n.getExtension('EXT_mesh_gpu_instancing') && !n.getCamera() && n.listChildren().length === 0 && n.getParentNode()) {
      clearNodeParent(n);
    }
  }
  await doc.transform(
    join({ keepNamed: false }),
    weld(),
    dedup(),
    textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [TEXTURA_DETALLE, TEXTURA_DETALLE], quality: 80, effort: 4, slots: /^(?!baseColor|emissive)/ }),
    textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [TEXTURA, TEXTURA], quality: 82, effort: 4, slots: /^(baseColor|emissive)/ }),
    prune({ keepAttributes: false, keepLeaves: false }),
    meshopt({ encoder: MeshoptEncoder, level: 'medium', quantizePosition: 16, quantizeNormal: 8, quantizeTexcoord: 12 }),
  );
  // Limpieza final: borra datos que ya no usa nadie (copias viejas de índices y copias).
  for (const a of root.listAccessors()) if (a.listParents().every(x => x === root)) a.dispose();
  await io.write(salida, doc);
  const dibujos = root.listNodes().reduce((s, n) => s + (n.getMesh()?.listPrimitives().length ?? 0), 0);
  const r = {
    capa: entrada.split('/').pop(),
    antesMB: +(statSync(entrada).size / 1e6).toFixed(1),
    despuesMB: +(statSync(salida).size / 1e6).toFixed(1),
    dibujos: [dibujosAntes, dibujos],
    trisDespues: Math.round(despues),
    segundos: Math.round((Date.now() - inicio) / 100) / 10,
  };
  resumen.despuesTris += r.trisDespues;
  resumen.capas.push(r);
  console.log(JSON.stringify(r));
}
console.log('RESUMEN ' + JSON.stringify({ ...resumen, capas: undefined }));
