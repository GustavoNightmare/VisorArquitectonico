// Optimiza un GLB para la web sin simplificar la geometría:
//   node optimizar.mjs entrada.glb salida.glb [tamañoMaxTextura]
// - dedup/prune: quita datos repetidos o sin uso (sin pérdida).
// - weld: une vértices idénticos (sin pérdida).
// - instance: objetos repetidos (plantas, bancas, personas) pasan a instancias GPU.
// - texturas: se reducen solo si superan el tamaño máximo y se guardan en WebP calidad alta.
// - meshopt: compresión de geometría con cuantización fina (16 bits en posiciones).
// Imprime un JSON con los tamaños antes/después.
import { statSync } from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dedup, instance, meshopt, prune, textureCompress, weld } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp';

const [entrada, salida, maxArg] = process.argv.slice(2);
if (!entrada || !salida) {
  console.error('uso: node optimizar.mjs entrada.glb salida.glb [tamañoMaxTextura]');
  process.exit(2);
}
const tamMax = Number(maxArg || process.env.VISOR_TEXTURA_MAX || 2048);

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

const inicio = Date.now();
const doc = await io.read(entrada);
const texturasAntes = doc.getRoot().listTextures().length;
await doc.transform(
  dedup(),
  weld(),
  instance({ min: 3 }),
  textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [tamMax, tamMax], quality: 90, effort: 4 }),
  prune({ keepAttributes: true, keepLeaves: false }),
  meshopt({ encoder: MeshoptEncoder, level: 'medium', quantizePosition: 16, quantizeNormal: 10, quantizeTexcoord: 14 }),
);
await io.write(salida, doc);
console.log(JSON.stringify({
  antes: statSync(entrada).size,
  despues: statSync(salida).size,
  texturas: texturasAntes,
  segundos: Math.round((Date.now() - inicio) / 100) / 10,
}));
