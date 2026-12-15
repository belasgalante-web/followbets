// Predictor de Líneas — mercado Resultado (1X2), v1. Endpoint HTTP.
// El cálculo vive en lib/predictor-resultado-core.js (compartido con el backtesting).

const { getStore, connectLambda } = require("@netlify/blobs");
const { calcularPrediccion } = require("./lib/predictor-resultado-core");
const stats = require("./lib/predictor-stats");

exports.handler = async function (event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return respond(500, { error: "Falta configurar API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };

  const p = event.queryStringParameters || {};
  const { fixtureId, homeId, awayId, kickoff, leagueId, referee, usarArbitro, usarXg, usarFactorLocalia, usarElo, usarFatiga, usarH2H, lambdaOverride } = p;
  if (!fixtureId || !homeId || !awayId || !kickoff) {
    return respond(400, { error: "Faltan parámetros: fixtureId, homeId, awayId, kickoff son obligatorios." });
  }
  const forzar = p.forzar === "1";
  // Diagnóstico de recalibración de pesos del ensamble — igual patrón que lambdaOverride, pero
  // 4 números en vez de 1 (así no hace falta mandar un objeto por querystring).
  const pesosOverride = (p.pesoXg || p.pesoElo || p.pesoGolesReales || p.pesoFatiga) ? {
    xg: p.pesoXg || null, elo: p.pesoElo || null, golesReales: p.pesoGolesReales || null, fatiga: p.pesoFatiga || null
  } : null;

  const store = getStore("predicciones");
  const claveCache = `resultado:${fixtureId}:${stats.MODEL_VERSION_RESULTADO}`;
  if (!forzar) {
    try {
      const cacheado = await store.get(claveCache, { type: "json" });
      if (cacheado) return respond(200, cacheado);
    } catch (e) { /* nada cacheado todavía, seguimos */ }
  }

  try {
    const prediccion = await calcularPrediccion({ fixtureId, homeId, awayId, kickoff, leagueId, referee, headers, usarArbitro, usarXg, usarFactorLocalia, usarElo, usarFatiga, usarH2H, lambdaOverride, pesosOverride });
    // Un cálculo con override (lambda o pesos) es un experimento puntual, no la predicción
    // real de este partido — no debe pisar el caché que sí lee todo el mundo.
    if (!prediccion.error && !lambdaOverride && !pesosOverride) {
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
