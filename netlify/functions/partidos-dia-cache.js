// Función programada — corre sola cada 1 minuto (piso real de Netlify Scheduled
// Functions, no se puede bajar a 30s) y le pide a la API el día de HOY (zona Argentina)
// una sola vez, guardando el resultado crudo en Blobs. Así el consumo de API para ver
// los marcadores del día queda fijo (~1.440 pedidos/día) sin importar cuántos usuarios
// estén mirando Games al mismo tiempo ni cada cuánto refresquen — todos leen el mismo
// dato cacheado vía la acción "fixtures-dia-cache" de football.js, que no le pega a la
// API en absoluto salvo que este cron todavía no haya corrido ni una vez.
// Para mañana + los 3 días siguientes (que no cambian en vivo) ver partidos-futuros-cache.js,
// que cachea lo mismo pero cada 5 horas en vez de cada 1 minuto.
//
// Decisión tomada a propósito, documentada en el registro de pendientes: se descartó el
// camino de 2 pedidos por corrida (con un setTimeout interno de 30s) para simular 30s
// reales — agrega riesgo de que la función se corte a mitad por el límite de ejecución,
// a cambio de una frescura que en la práctica el usuario casi no nota. Con 1 pedido por
// minuto, en el peor caso un marcador puede tardar hasta 60s en reflejarse.

const { getStore, connectLambda } = require("@netlify/blobs");

const BASE_URL = "https://v3.football.api-sports.io";
const TZ = "America/Argentina/Buenos_Aires";

function fechaHoyArgentina() {
  return new Date().toLocaleDateString("en-CA", { timeZone: TZ });
}

exports.handler = async function (event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return responder(500, { error: "Falta configurar API_FOOTBALL_KEY." });

  const fecha = fechaHoyArgentina();
  const store = getStore("games-cache");

  try {
    const resp = await fetch(`${BASE_URL}/fixtures?date=${fecha}&timezone=${encodeURIComponent(TZ)}`, {
      headers: { "x-apisports-key": API_KEY }
    });
    const data = await resp.json();
    const erroresAPI = extraerErrores(data);
    if (erroresAPI.length) {
      return responder(502, { error: "La API devolvió errores, no se actualizó el caché.", erroresAPI, fecha });
    }

    await store.setJSON(`fixtures-dia-${fecha}`, {
      fecha,
      actualizado: new Date().toISOString(),
      response: data.response || []
    });

    return responder(200, { ok: true, fecha, cantidad: (data.response || []).length });
  } catch (err) {
    return responder(502, { error: "Falló el refresco del caché de Games.", detalle: err.message, fecha });
  }
};

function extraerErrores(data) {
  const erroresAPI = [];
  if (data && data.errors) {
    if (Array.isArray(data.errors) && data.errors.length) erroresAPI.push(...data.errors);
    else if (typeof data.errors === "object" && Object.keys(data.errors).length) erroresAPI.push(...Object.values(data.errors));
  }
  return erroresAPI;
}

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
