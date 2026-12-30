/* Anolith Field PRUEBA: funciona sin señal y envía lo pendiente cuando vuelve la conexión. */
const VERSION = "prueba-1";
const CAJA = "field-prueba-" + VERSION, BASE = ["./", "index.html", "sync.js", "manifest.webmanifest", "icono-192.png", "icono-512.png", "icono-mascara.png"];
importScripts("sync.js");
self.addEventListener("install", e => e.waitUntil(caches.open(CAJA).then(c => c.addAll(BASE.map(u => new Request(u, { cache: "reload" }))))));
self.addEventListener("activate", e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("field-prueba-") && k !== CAJA) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener("message", e => { if (e.data === "actualizar") self.skipWaiting() });
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || !u.href.startsWith(self.registration.scope)) return;
  e.respondWith((async () => {
    const c = await caches.open(CAJA), k = e.request.mode === "navigate" ? "index.html" : e.request, r = await c.match(k, { ignoreSearch: true });
    return r || fetch(e.request);
  })());
});
self.addEventListener("sync", e => {
  if (e.tag !== "enviar") return;
  e.waitUntil(self.Field.sync().then(async r => {
    for (const c of await self.clients.matchAll()) c.postMessage("sync");
    if (!r.ok && r.red) throw new Error(r.error); /* el navegador lo intenta de nuevo */
  }));
});
