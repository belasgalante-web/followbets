// Registra UN evento de uso de la app (qué pestaña/sub-pestaña se abrió, desde qué
// dispositivo anónimo) — alimenta "Estadísticas de uso" (modo admin, ver trackeo-admin.js).
// Pensada para ser llamada fire-and-forget desde el frontend (trackearEvento() en
// index.html): nunca debe tardar, nunca debe romper nada si falla.
//
// Cada evento se guarda en su propia clave (sin leer-modificar-escribir un contador
// compartido), para no pisarse entre dispositivos distintos escribiendo al mismo tiempo.
// La clave incluye la fecha (zona Argentina) primero, así trackeo-admin.js puede leer solo
// los últimos N días sin tener que listar el store completo.
//
// v2 (24/12/2026): pasa a función "v2" de Netlify (.mjs) para leer context.geo. En la
// apertura de la app (seccion=app) guarda además, sin IP ni nada personal:
//   pais (código ISO, ej. "AR") y region (provincia/estado) — los da Netlify por la IP, que
//   NO se guarda. El país es confiable; la provincia es aproximada.
//   modo ("instalada" o "navegador"), so ("iPhone", "iPad", "Android", "Compu") y origen
//   ("Directo", "X", "WhatsApp", …) — los manda el frontend.
//
// Respaldo con cookie (24/12/2026): Safari borra el localStorage de un sitio que no se visita
// en 7 días, y ese celular volvía a contar como nuevo. Ahora esta función también guarda el id
// en una cookie propia (fb_disp, HttpOnly, ~400 días), que Safari no borra a los 7 días. Si
// llega la cookie, manda la cookie: el evento se guarda con ese id y la respuesta lo devuelve
// para que el frontend lo vuelva a guardar en localStorage. La app instalada en el iPhone y
// Safari tienen cookies separadas, así que siguen contando como dos.
// Robots y pruebas (24/12/2026): si el user agent es de un robot conocido, o el pedido viene de
// una vista previa o del link fijo de un deploy, no se guarda nada.
//
// Uso real (GET, desde el frontend): ?seccion=tab&detalle=mercados&dispositivo=<uuid>
// seccion: "app" (abrió la app), "tab" (pestaña principal), "partido-tab" (sub-pestaña de
// la ficha de partido), "equipo-tab" (sub-pestaña de la ficha de equipo, desde 03/10/2026),
// "picks-vista", "partido" (abrió un partido; detalle "Deporte|Liga", desde 24/12/2026) y
// "busqueda" (eligió un resultado del buscador; detalle "tipo|nombre", desde 24/12/2026).
// detalle: el nombre puntual (ej. "mercados", "h2h", "predictor", "plantel").

import { getStore } from "@netlify/blobs";

const TZ = "America/Argentina/Buenos_Aires";
const corto = (v, n) => String(v || "").slice(0, n);
const COOKIE = "fb_disp";
const MAX_AGE = 400 * 24 * 3600;
const ID_VALIDO = /^[A-Za-z0-9-]{8,60}$/;
const ROBOT = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|embedly|pingdom|monitor|curl|wget|python|node-fetch|axios|claude|compatible;|^node/i;
// Vistas previas y links fijos de cada deploy ("deploy-preview-14--followbets…", "6b2d…--followbets…"):
// ahí entran el robot de Netlify que saca la captura de cada deploy y las pruebas. No se cuentan.
const HOST_PRUEBA = /--followbets\.netlify\.app$/i;

function leerCookie(req) {
  const m = (req.headers.get("cookie") || "").match(/(?:^|;\s*)fb_disp=([^;]+)/);
  return m && ID_VALIDO.test(m[1]) ? m[1] : null;
}

export default async (req, context) => {
  const params = new URL(req.url).searchParams;
  const seccion = corto(params.get("seccion"), 40);
  const detalle = corto(params.get("detalle"), 80);
  if (!seccion) return respond(400, { error: "Falta 'seccion'." });
  if (ROBOT.test(req.headers.get("user-agent") || "")) return respond(200, { ok: false, motivo: "robot" });
  let host = "";
  try { host = new URL(req.url).hostname; } catch (e) {}
  if (HOST_PRUEBA.test(host) || HOST_PRUEBA.test(req.headers.get("x-forwarded-host") || "")) return respond(200, { ok: false, motivo: "prueba" });
  const local = corto(params.get("dispositivo"), 60);
  const deCookie = leerCookie(req);
  const dispositivo = deCookie || (ID_VALIDO.test(local) ? local : "sin-id");
  const cookie = dispositivo !== "sin-id"
    ? `${COOKIE}=${dispositivo}; Max-Age=${MAX_AGE}; Path=/; Secure; HttpOnly; SameSite=Lax` : null;

  try {
    const fecha = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
    const ev = { fecha, seccion, detalle, dispositivo, ts: new Date().toISOString() };
    if (seccion === "app") {
      const geo = (context && context.geo) || {};
      ev.pais = corto(geo.country && geo.country.code, 4);
      ev.region = corto(geo.subdivision && geo.subdivision.name, 60);
      ev.modo = corto(params.get("modo"), 12);
      ev.so = corto(params.get("so"), 12);
      ev.origen = corto(params.get("origen"), 40);
    }
    const store = getStore("trackeo-uso-v2"); // reinicio a cero del 24/12/2026; lo anterior queda en "trackeo-uso"
    const clave = `evento:${fecha}:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (deCookie && local && deCookie !== local) ev.recuperado = true; // el localStorage se había borrado
    await store.setJSON(clave, ev);
    return respond(200, { ok: true, dispositivo }, cookie);
  } catch (err) {
    // Si falla, no importa — es solo una métrica. No queremos que esto tire error visible
    // en la consola del navegador de nadie.
    return respond(200, { ok: false, error: err.message }, cookie);
  }
};

function respond(status, bodyObj, cookie) {
  const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
  if (cookie) headers["Set-Cookie"] = cookie;
  return new Response(JSON.stringify(bodyObj), { status, headers });
}
