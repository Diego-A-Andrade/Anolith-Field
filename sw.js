/* Anolith Field: funciona sin señal y envía lo pendiente cuando vuelve la conexión. */
const VERSION = "2.1.0";
const CAJA = "field-neon-" + VERSION, BASE = ["./", "index.html", "sync.js", "manifest.webmanifest", "icono-192.png", "icono-512.png", "icono-mascara.png"];
importScripts("sync.js");
self.addEventListener("install", e => e.waitUntil(caches.open(CAJA).then(c => c.addAll(BASE.map(u => new Request(u, { cache: "reload" }))))));
self.addEventListener("activate", e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith("field-neon-") && k !== CAJA) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener("message", e => { if (e.data === "actualizar") self.skipWaiting() });
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || !u.href.startsWith(self.registration.scope)) return;
  /* solo la app abre index.html; otros archivos, como jwks.json, se ven tal cual */
  const app = u.href.split(/[?#]/)[0].replace(/index\.html$/, "") === self.registration.scope;
  if (e.request.mode === "navigate" && !app) return;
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
