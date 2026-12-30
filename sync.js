/* Anolith Field: base local y envío. Lo usan la página y el service worker. */
(function (G) {
"use strict";
let pdb = null;
function abrir() {
  return pdb ??= new Promise((ok, mal) => {
    const r = indexedDB.open("anolith-field-neon", 2);
    r.onupgradeneeded = e => {
      const d = r.result;
      if (e.oldVersion < 2) d.createObjectStore("avances", { keyPath: "aid" });
      if (e.oldVersion >= 1) return;
      d.createObjectStore("kv");
      d.createObjectStore("marcas", { keyPath: "o", autoIncrement: true });
      d.createObjectStore("notas", { keyPath: "nid" });
      d.createObjectStore("fotos", { keyPath: "fid" });
    };
    r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); pdb = null }; ok(r.result) };
    r.onerror = () => { pdb = null; mal(r.error) };
  });
}
/* fn(tienda) devuelve una petición; se resuelve cuando la transacción quedó escrita en disco */
async function tx(tienda, modo, fn) {
  const d = await abrir();
  return new Promise((ok, mal) => {
    const t = d.transaction(tienda, modo, modo === "readwrite" ? { durability: "strict" } : undefined);
    const r = fn(t.objectStore(tienda));
    t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => mal(t.error || new Error("No se pudo guardar"));
  });
}
const get = (s, k) => tx(s, "readonly", o => o.get(k));
const all = s => tx(s, "readonly", o => o.getAll());
const put = (s, v, k) => tx(s, "readwrite", o => k === undefined ? o.put(v) : o.put(v, k));
const putAll = (s, l) => tx(s, "readwrite", o => { l.forEach(v => o.put(v)) });
const del = (s, k) => tx(s, "readwrite", o => o.delete(k));
/* cambia un registro leyendo su última versión dentro de la misma transacción */
const edit = (s, k, fn) => tx(s, "readwrite", o => { const r = o.get(k); r.onsuccess = () => { if (r.result) { const v = fn(r.result); if (v) o.put(v) } } });

const err = (msg, x) => Object.assign(new Error(msg), x);
const conLlave = (n, opt, fn) => G.navigator.locks ? G.navigator.locks.request(n, opt, fn) : fn({});

async function pedir(url, opt, ms) {
  const a = new AbortController(), t = setTimeout(() => a.abort(), ms || 20000);
  try { return await fetch(url, { ...opt, signal: a.signal, cache: "no-store" }) }
  catch (e) { throw err("Sin conexión con el servidor", { red: true }) }
  finally { clearTimeout(t) }
}
/* llave de conexión: dirección de Data API + "~" + token firmado. La crea Anolith Metrics. */
function abrirLlave(cod) {
  const m = String(cod || "").replace(/\s+/g, "").match(/(https?:\/\/[^~#]+)~([\w-]+\.([\w-]+)\.[\w-]+)$/);
  if (!m) throw err("Ese código no es una llave de conexión. Cópialo completo desde Anolith Metrics.");
  let p; try { p = JSON.parse(atob(m[3].replace(/-/g, "+").replace(/_/g, "/"))) } catch (e) { throw err("El código está incompleto. Cópialo de nuevo.") }
  return { url: m[1].replace(/\/+$/, ""), at: m[2], uid: p.sub, exp: p.exp * 1000 };
}
async function entrar(cod) {
  const s = abrirLlave(cod);
  if (s.exp < Date.now()) throw err("Esa llave ya venció. Crea otra en Anolith Metrics.");
  const r = await pedir(s.url + "/metrics_paquete?select=mina&limit=1", { headers: { Authorization: "Bearer " + s.at } });
  if (!r.ok) throw await fallo(r);
  const antes = await get("kv", "proy"), ahora = s.url + "~" + s.uid;
  if (antes && antes !== ahora) await mudar();
  await put("kv", ahora, "proy"); await put("kv", s, "ses"); return s;
}
async function fallo(r) {
  const j = await r.json().catch(() => ({})), c = j.code || "";
  if (r.status === 401) return err("Neon no aceptó la llave. Revisa que jwks.json esté publicado y sea el de esta llave.", { ses: true, http: 401 });
  if (r.status === 404 || /PGRST205|42P01/.test(c)) return err("Neon no encuentra las tablas. Ejecuta 1_neon.sql y toca Refresh schema cache.", { http: r.status });
  if (r.status === 403 || c === "42501") return err("Neon no dio permiso. Ejecuta de nuevo 1_neon.sql.", { http: r.status });
  return err("El servidor rechazó el envío (" + r.status + (j.message ? ": " + j.message : "") + ").", { red: r.status >= 500 || r.status === 429, http: r.status });
}
/* cambio de proyecto: lo que Metrics ya incorporó queda como historial; el resto, y las notas y fotos que siguen en el teléfono, se envían al proyecto nuevo */
async function mudar() {
  const P = await get("kv", "pkg") || {};
  for (const x of await all("marcas")) if (x.seq) await edit("marcas", x.o, v => ({ ...v, seq: v.seq <= (P[v.mina]?.cur || 0) ? -1 : undefined }));
  for (const f of await all("fotos")) if (f.borrada || !f.blob) await del("fotos", f.fid); else if (f.ruta) await edit("fotos", f.fid, ({ ruta, ...v }) => v);
  for (const n of await all("notas")) await edit("notas", n.nid, v => ({ ...v, env: -1 }));
  for (const a of await all("avances")) await edit("avances", a.aid, v => ({ ...v, env: -1 }));
  await del("kv", "pkg");
}
const sesion = () => get("kv", "ses");
const salir = () => del("kv", "ses");
async function token() {
  const s = await sesion();
  if (!s || s.mala) throw err("Conecta el teléfono para enviar.", { ses: true });
  if (s.exp < Date.now()) { await put("kv", { ...s, mala: true }, "ses"); throw err("La llave venció. Crea otra en Anolith Metrics; tus registros siguen guardados.", { ses: true }) }
  return s;
}
async function api(ruta, opt = {}, ms) {
  const s = await token(), r = await pedir(s.url + ruta, { ...opt, headers: { Authorization: "Bearer " + s.at, ...(opt.headers || {}) } }, ms);
  if (!r.ok) throw await fallo(r);
  return r;
}
const json = (m, b, pref) => ({ method: m, headers: { "Content-Type": "application/json", Prefer: pref }, body: JSON.stringify(b) });

/* ---- envío ---- */
async function enviarMarcas() {
  let n = 0;
  for (;;) {
    const l = (await all("marcas")).filter(x => !x.seq).slice(0, 150);
    if (!l.length) return n;
    await api("/metrics_marcas?on_conflict=eid", json("POST", l.map(({ o, seq, ...x }) => x), "resolution=ignore-duplicates,return=minimal"));
    const q = await (await api("/metrics_marcas?select=eid,seq&eid=in.(" + l.map(x => x.eid).join(",") + ")")).json();
    const S = Object.fromEntries(q.map(x => [x.eid, +x.seq]));
    for (const x of l) if (S[x.eid]) await edit("marcas", x.o, v => ({ ...v, seq: S[x.eid] }));
    if (!q.length) throw err("El servidor no confirmó las marcas.", { red: true });
    n += q.length;
  }
}
/* avances estimados. Si la tabla aún no existe en Neon, quedan guardados y no frenan el resto del envío */
async function enviarAvances() {
  for (const a of await all("avances")) {
    if (a.env === a.ver) continue;
    const { ver, env, ...x } = a;
    try { await api("/metrics_avances?on_conflict=aid", json("POST", [{ ...x, borrada: !!a.borrada }], "resolution=merge-duplicates,return=minimal")) }
    catch (e) { if (e.http === 404) return "Falta ejecutar 2_neon_avances.sql en Neon. Los avances nuevos siguen guardados en el teléfono."; throw e }
    await edit("avances", a.aid, v => ({ ...v, env: ver }));
  }
  return "";
}
async function enviarNota(nid) {
  const n = await get("notas", nid), F = (await all("fotos")).filter(f => f.nid === nid && f.ruta && !f.borrada);
  await api("/metrics_notas?on_conflict=nid", json("POST", [{ nid, mina: n.mina, n: n.n, labor: n.labor, fecha: n.fecha, texto: n.texto, borrada: !!n.borrada, hecho: n.hecho, fotos: n.borrada ? [] : F.map(f => ({ p: f.ruta, w: f.w, h: f.h })) }], "resolution=merge-duplicates,return=minimal"));
  await edit("notas", nid, v => ({ ...v, env: n.ver }));
}
async function enviarNotas() {
  for (const n of await all("notas")) if (n.env !== n.ver) await enviarNota(n.nid);
}
const PARTE = 240000;
const aTexto = b => new Promise((ok, mal) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1]); r.onerror = () => mal(r.error); r.readAsDataURL(b) });
async function enviarFotos() {
  for (const f of await all("fotos")) {
    if (f.ruta || f.borrada || f.suelta || !f.blob) continue;
    const ruta = f.nid + "/" + f.fid, t = await aTexto(f.blob), total = Math.ceil(t.length / PARTE);
    const ya = new Set((await (await api("/metrics_fotos?select=n&ruta=eq." + encodeURIComponent(ruta))).json()).map(x => x.n));
    for (let n = 0; n < total; n++) if (!ya.has(n)) await api("/metrics_fotos?on_conflict=owner,ruta,n", json("POST", [{ ruta, n, total, datos: t.slice(n * PARTE, (n + 1) * PARTE) }], "resolution=ignore-duplicates,return=minimal"), 120000);
    await edit("fotos", f.fid, v => ({ ...v, ruta }));
    await edit("notas", f.nid, v => ({ ...v, ver: v.ver + 1 }));
    await enviarNota(f.nid);
  }
}
async function traer() {
  const P = await get("kv", "pkg") || {};
  const l = await (await api("/metrics_paquete?select=mina,at")).json();
  let cambio = Object.keys(P).some(m => !l.some(x => x.mina === m));
  const N = {};
  for (const x of l) {
    if (P[x.mina]?.at === x.at) { N[x.mina] = P[x.mina]; continue }
    const [d] = await (await api("/metrics_paquete?select=mina,cur,at,data&mina=eq." + encodeURIComponent(x.mina))).json();
    if (d) { N[x.mina] = d; cambio = true }
  }
  if (cambio) await put("kv", N, "pkg");
  return cambio;
}
/* limpia lo ya incorporado hace más de 90 días; las fotos quedan en la nube */
async function limpiar() {
  const lim = Date.now() - 90 * 864e5, P = await get("kv", "pkg") || {};
  for (const x of await all("marcas")) if (x.seq && x.seq <= (P[x.mina]?.cur || 0) && Date.parse(x.hecho) < lim) await del("marcas", x.o);
  for (const a of await all("avances")) if (a.env === a.ver && Date.parse(a.hecho) < lim && (a.borrada || (P[a.mina]?.data.av || []).every(x => x.aid !== a.aid || x.e === "ok"))) await del("avances", a.aid);
  const viejas = new Set();
  for (const n of await all("notas")) if (n.env === n.ver && Date.parse(n.hecho) < lim) viejas.add(n.nid);
  const F = await all("fotos");
  for (const nid of viejas) if (!F.some(f => f.nid === nid && !f.ruta && !f.borrada)) { for (const f of F) if (f.nid === nid) await del("fotos", f.fid); await del("notas", nid) }
}
/* Orden: primero lo que mueve los KPI, después la lista de frentes, después notas y al final las fotos (lo más pesado). */
function sync(aviso) {
  return conLlave("anolith-field-neon-sync", { ifAvailable: true }, async l => {
    if (!l) return { ocupado: true };
    const r = { ok: false };
    try {
      r.marcas = await enviarMarcas(); aviso && aviso();
      const falta = await enviarAvances();
      r.pkg = await traer(); aviso && aviso();
      await enviarNotas(); aviso && aviso();
      await enviarFotos(); await limpiar();
      if (falta) throw err(falta);
      r.ok = true; await put("kv", Date.now(), "ult"); await del("kv", "err");
    } catch (e) { r.error = e.message; r.red = !!e.red; r.ses = !!e.ses; await put("kv", { t: Date.now(), m: e.message, red: r.red, ses: r.ses }, "err") }
    aviso && aviso();
    return r;
  });
}

/* ---- reglas de marcado: las mismas de Anolith Metrics ----
   fecha = mapeado · P|d1|%|motivo = parcial · Q|d1|%|fecha = parcial completado · X|motivo = no mapeable · null = pendiente */
function leer(v) {
  if (!v) return { st: "pend", pp: 0, d1: "" };
  const q = v.split("|");
  if (v[0] === "X") return { st: "no", pp: 0, d1: "", mot: q[1] || "" };
  if (v[0] === "P") return { st: "pend", pp: +q[2] || 0, d1: q[1], mot: q[3] || "" };
  if (v[0] === "Q") return { st: "ok", pp: +q[2] || 0, d1: q[1], md: q[3] };
  return { st: "ok", pp: 0, d1: "", md: v };
}
const LIM = s => String(s || "").trim().slice(0, 80).replace(/\|/g, "/");
function marca(acc, v, fecha, pc, mot) {
  const a = leer(v);
  if (acc === "map") return a.pp && a.st === "pend" ? "Q|" + a.d1 + "|" + a.pp + "|" + fecha : fecha;
  if (acc === "par") return "P|" + (a.d1 || fecha) + "|" + Math.min(99, Math.max(1, Math.round(pc) || 50)) + "|" + LIM(mot);
  if (acc === "no") { const m = LIM(mot); return "X" + (m ? "|" + m : "") }
  return null;
}
/* desde el valor actual, sigue la cadena de marcas de un disparo. choque = lo actual no calza con ninguna */
function cadena(cur, evs) {
  cur ??= null; let i = -1;
  for (let j = evs.length - 1; j >= 0; j--) if ((evs[j].res ?? null) === cur) { i = j + 1; break }
  if (i < 0) i = evs.findIndex(e => (e.base ?? null) === cur);
  if (i < 0) return { choque: true, v: evs.at(-1).res ?? null, usar: [] };
  return { choque: false, v: i < evs.length ? evs.at(-1).res ?? null : cur, usar: evs.slice(i) };
}
G.Field = { get, all, put, putAll, del, edit, abrirLlave, entrar, sesion, salir, token, sync, leer, marca, cadena, api };
})(typeof self !== "undefined" ? self : globalThis);
