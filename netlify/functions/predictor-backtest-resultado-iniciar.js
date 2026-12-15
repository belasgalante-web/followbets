// Arranca un backtest grande de Resultado en segundo plano — mismo patrón que
// partidos-reindex-reset: esta función solo prepara el trabajo (arma la lista de
// partidos candidatos, guarda el estado en cero), y la función programada
// predictor-backtest-resultado-avanzar.js lo va completando de a tandas, sola,
// sin que ninguna llamada individual tenga que correr contra el límite de tiempo
// de Netlify — que es justo el problema que tenía la versión síncrona con n grande.

const { getStore, connectLambda } = require("@netlify/blobs");
const { obtenerCandidatosDesdeBase, parsearFlagsResultado, claveJobResultado } = require("./lib/backtest-resultado-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

const N_MAXIMO_GRANDE = 500;

async function handlerInterno(event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  const leagueId = p.leagueId;
  if (!leagueId) return { statusCode: 400, body: JSON.stringify({ error: "Falta el parámetro leagueId." }) };

  const n = Math.min(N_MAXIMO_GRANDE, Math.max(1, parseInt(p.n, 10) || 100));
  const flags = parsearFlagsResultado(p);
  const clave = claveJobResultado(leagueId, n, flags);

  const storeJobs = getStore("backtest-jobs-resultado");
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
      mensaje: "Backtest grande iniciado. La función programada lo va a ir completando sola en tandas.",
      clave, n_pedido: n, n_encontrados: fixtures.length,
      tandas_estimadas: Math.ceil(fixtures.length / 8)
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
