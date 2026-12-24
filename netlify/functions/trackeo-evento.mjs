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
// Uso real (GET, desde el frontend): ?seccion=tab&detalle=mercados&dispositivo=<uuid>
// seccion: "app" (abrió la app), "tab" (pestaña principal), "partido-tab" (sub-pestaña de
// la ficha de partido), "equipo-tab" (sub-pestaña de la ficha de equipo, desde 03/10/2026),
// "picks-vista", "partido" (abrió un partido; detalle "Deporte|Liga", desde 24/12/2026) y
// "busqueda" (eligió un resultado del buscador; detalle "tipo|nombre", desde 24/12/2026).
// detalle: el nombre puntual (ej. "mercados", "h2h", "predictor", "plantel").

import { getStore } from "@netlify/blobs";

const TZ = "America/Argentina/Buenos_Aires";
const corto = (v, n) => String(v || "").slice(0, n);

export default async (req, context) => {
  const params = new URL(req.url).searchParams;
  const seccion = corto(params.get("seccion"), 40);
  const detalle = corto(params.get("detalle"), 80);
  const dispositivo = corto(params.get("dispositivo") || "sin-id", 60);
  if (!seccion) return respond(400, { error: "Falta 'seccion'." });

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
    const store = getStore("trackeo-uso");
    const clave = `evento:${fecha}:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await store.setJSON(clave, ev);
    return respond(200, { ok: true });
  } catch (err) {
    // Si falla, no importa — es solo una métrica. No queremos que esto tire error visible
    // en la consola del navegador de nadie.
    return respond(200, { ok: false, error: err.message });
  }
};

function respond(status, bodyObj) {
  return new Response(JSON.stringify(bodyObj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}
