// Mide un GLB: bytes de texturas vs geometría, formatos, tamaño de texturas, triángulos y draw calls.
//   node medir.mjs archivo.glb [...]
import { statSync } from 'node:fs';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import sharp from 'sharp';

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

for (const archivo of process.argv.slice(2)) {
  const doc = await io.read(archivo);
  const root = doc.getRoot();
  let texBytes = 0, gpu = 0;
  const formatos = {}, lados = {};
  for (const t of root.listTextures()) {
    const img = t.getImage();
    texBytes += img?.byteLength ?? 0;
    formatos[t.getMimeType()] = (formatos[t.getMimeType()] || 0) + 1;
    const [w, h] = t.getSize() ?? [0, 0];
    gpu += w * h * 4 * 1.33;
    const lado = Math.max(w, h);
    lados[lado] = (lados[lado] || 0) + 1;
  }
  let tris = 0, prims = 0;
  for (const n of root.listNodes()) {
    const m = n.getMesh();
    if (!m) continue;
    const inst = n.getExtension('EXT_mesh_gpu_instancing');
    const copias = inst ? (inst.listAttributes()[0]?.getCount() ?? 1) : 1;
    for (const p of m.listPrimitives()) {
      prims++;
      const idx = p.getIndices();
      const t = idx ? idx.getCount() / 3 : (p.getAttribute('POSITION')?.getCount() ?? 0) / 3;
      tris += t * copias;
    }
  }
  const total = statSync(archivo).size;
  console.log(JSON.stringify({
    archivo: archivo.split('/').pop(), MB: +(total / 1e6).toFixed(1),
    texturasMB: +(texBytes / 1e6).toFixed(1), geometriaMB: +((total - texBytes) / 1e6).toFixed(1),
    texturas: root.listTextures().length, formatos, lados, gpuMB: Math.round(gpu / 1e6),
    materiales: root.listMaterials().length, drawCalls: prims, triangulosM: +(tris / 1e6).toFixed(2),
    extensiones: root.listExtensionsUsed().map(e => e.extensionName),
  }));
}
