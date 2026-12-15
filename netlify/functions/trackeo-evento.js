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
// Uso real (GET, desde el frontend): ?seccion=tab&detalle=mercados&dispositivo=<uuid>
// seccion: "app" (abrió la app), "tab" (pestaña principal), "partido-tab" (sub-pestaña de
// la ficha de partido) o "equipo-tab" (sub-pestaña de la ficha de equipo, desde 03/10/2026).
// detalle: el nombre puntual (ej. "mercados", "h2h", "predictor", "plantel").

const { getStore, connectLambda } = require("@netlify/blobs");

const TZ = "America/Argentina/Buenos_Aires";

exports.handler = async function (event) {
  connectLambda(event);
  const params = event.queryStringParameters || {};
  const seccion = (params.seccion || "").slice(0, 40);
  const detalle = (params.detalle || "").slice(0, 60);
  const dispositivo = (params.dispositivo || "sin-id").slice(0, 60);
  if (!seccion) return respond(400, { error: "Falta 'seccion'." });

  try {
    const fecha = new Date().toLocaleDateString("en-CA", { timeZone: TZ });
    const store = getStore("trackeo-uso");
    const clave = `evento:${fecha}:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await store.setJSON(clave, { fecha, seccion, detalle, dispositivo, ts: new Date().toISOString() });
    return respond(200, { ok: true });
  } catch (err) {
    // Si falla, no importa — es solo una métrica. No queremos que esto tire error visible
    // en la consola del navegador de nadie.
    return respond(200, { ok: false, error: err.message });
  }
};

function respond(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
