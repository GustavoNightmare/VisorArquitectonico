// Caché de modelos 3D del visor.
// Los archivos de cada proyecto llevan su versión en la dirección (…/capa-00.glb?v=123). Si el
// proyecto se reconvierte, cambia el número: se baja el nuevo y se borra el viejo. Así nunca se
// muestra un modelo desactualizado y la segunda visita no vuelve a descargar nada.
const CACHE = 'visor-modelos-v1';
const MODELO = /^\/api\/proyectos\/[^/]+\/archivos\/[^/]+$/;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', evento => {
  evento.waitUntil((async () => {
    for (const nombre of await caches.keys()) if (nombre !== CACHE) await caches.delete(nombre);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', evento => {
  const { request } = evento;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !MODELO.test(url.pathname) || !url.searchParams.has('v')) return;
  evento.respondWith(desdeCache(request, url));
});

async function desdeCache(request, url) {
  const cache = await caches.open(CACHE);
  const guardada = await cache.match(request);
  if (guardada) return guardada;
  const respuesta = await fetch(request);
  if (respuesta.status === 200) {
    const copia = respuesta.clone();
    // Sin bloquear la respuesta: se borra la versión vieja del mismo archivo y se guarda la nueva.
    (async () => {
      try {
        for (const clave of await cache.keys()) {
          const u = new URL(clave.url);
          if (u.pathname === url.pathname && u.search !== url.search) await cache.delete(clave);
        }
        await cache.put(request, copia);
      } catch {
        /* sin espacio: se queda sin guardar, la página funciona igual */
      }
    })();
  }
  return respuesta;
}
