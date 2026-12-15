// Arranca un backtest grande de Goles en segundo plano — mismo patrón que
// predictor-backtest-resultado-iniciar.js.

const { getStore, connectLambda } = require("@netlify/blobs");
const { obtenerCandidatosDesdeBase, parsearFlagsBase, claveJobGoles } = require("./lib/backtest-goles-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

const N_MAXIMO_GRANDE = 500;

async function handlerInterno(event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  const leagueId = p.leagueId;
  if (!leagueId) return { statusCode: 400, body: JSON.stringify({ error: "Falta el parámetro leagueId." }) };

  const n = Math.min(N_MAXIMO_GRANDE, Math.max(1, parseInt(p.n, 10) || 100));
  const flags = parsearFlagsBase(p);
  const clave = claveJobGoles(leagueId, n, flags);

  const storeJobs = getStore("backtest-jobs-goles");
  const storePartidos = getStore("partidos-completos");

  const fixtures = await obtenerCandidatosDesdeBase(storePartidos, leagueId, n, 0);
  if (!fixtures.length) {
    return { statusCode: 200, body: JSON.stringify({ error: "sin_partidos", message: "No se encontraron partidos finalizados para esta liga en nuestra base." }) };
  }

  const job = {
    clave, leagueId, n, flags, fixtureIds: fixtures.map(f => f.fixture.id), nEncontrados: fixtures.length,
    cursor: 0, resultados: [], saltados: { sin_resultado_real: 0, dato_goles_faltante: 0, error_calculo: 0, datos_insuficientes: 0 },
    muestraErrores: [], terminado: false, iniciado: new Date().toISOString()
  };
  await storeJobs.setJSON(clave, job);

  return {
    statusCode: 200,
    body: JSON.stringify({
      mensaje: "Backtest grande de Goles iniciado. La función programada lo va a ir completando sola en tandas.",
      clave, n_pedido: n, n_encontrados: fixtures.length,
      tandas_estimadas: Math.ceil(fixtures.length / 3)
    })
  };
}

exports.handler = async function (event) {
  try {
    return conCharsetUTF8(await handlerInterno(event));
  } catch (err) {
    return conCharsetUTF8({ statusCode: 200, body: JSON.stringify({ error: "error_inesperado", detalle: err.message }) });
  }
};
