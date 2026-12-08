// Cuántos bytes de texturas se repiten entre las capas de un nivel (cada GLB trae su propia copia).
//   node duplicados.mjs carpeta [sufijo]   (sufijo: '' | '.media' | '.liviana')
import { readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const [carpeta, sufijo = ''] = process.argv.slice(2);
const re = new RegExp(`^capa-\\d\\d${sufijo.replace('.', '\\.')}\\.glb$`);
const vistos = new Map();
let total = 0, repetidos = 0;
for (const f of readdirSync(carpeta).filter(f => re.test(f)).sort()) {
  const doc = await io.read(`${carpeta}/${f}`);
  for (const t of doc.getRoot().listTextures()) {
    const img = t.getImage();
    if (!img) continue;
    const h = createHash('sha1').update(img).digest('hex');
    total += img.byteLength;
    if (vistos.has(h)) repetidos += img.byteLength;
    else vistos.set(h, f);
  }
}
console.log(JSON.stringify({ sufijo: sufijo || 'completa', texturasMB: +(total / 1e6).toFixed(1), repetidasMB: +(repetidos / 1e6).toFixed(1) }));
