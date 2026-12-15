// Predictor de Líneas — mercado Tarjetas, v1. Endpoint HTTP.
// El cálculo vive en lib/predictor-tarjetas-core.js (compartido con el backtesting).

const { getStore, connectLambda } = require("@netlify/blobs");
const { calcularPrediccion } = require("./lib/predictor-tarjetas-core");
const stats = require("./lib/predictor-stats");

exports.handler = async function (event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return respond(500, { error: "Falta configurar API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };

  const p = event.queryStringParameters || {};
  const { fixtureId, homeId, awayId, kickoff, referee, leagueId } = p;
  if (!fixtureId || !homeId || !awayId || !kickoff) {
    return respond(400, { error: "Faltan parámetros: fixtureId, homeId, awayId, kickoff son obligatorios." });
  }
  const forzar = p.forzar === "1";

  const store = getStore("predicciones");
  const claveCache = `tarjetas:${fixtureId}:${stats.MODEL_VERSION_TARJETAS}`;
  if (!forzar) {
    try {
      const cacheado = await store.get(claveCache, { type: "json" });
      if (cacheado) return respond(200, cacheado);
    } catch (e) { /* nada cacheado todavía, seguimos */ }
  }

  try {
    const prediccion = await calcularPrediccion({ fixtureId, homeId, awayId, kickoff, referee, leagueId, headers });
    if (!prediccion.error) {
      try { await store.setJSON(claveCache, prediccion); } catch (e) { /* si falla el cacheo, igual devolvemos el resultado */ }
    }
    return respond(200, prediccion);
  } catch (err) {
    return respond(502, { error: "No se pudo calcular la predicción.", detalle: err.message });
  }
};

function respond(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
