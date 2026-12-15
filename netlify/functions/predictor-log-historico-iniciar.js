// Arranca un job de backfill del log histórico para UN mercado + UNA liga — recrea la
// predicción de todos los partidos ya terminados que tengamos guardados de esa liga
// (2024-2026), junto con su resultado real. La función programada (avanzar) lo va
// completando solo, en tandas.
//
// Uso: ?market=goles&leagueId=128

const { getStore, connectLambda } = require("@netlify/blobs");
const { MERCADOS_VALIDOS, obtenerTodosLosFinalizados } = require("./lib/log-historico-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

function claveJob(market, leagueId) {
  return `${market}:${leagueId}`;
}

async function handlerInterno(event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  const market = p.market;
  const leagueId = p.leagueId;
  if (!market || !MERCADOS_VALIDOS.includes(market)) {
    return { statusCode: 400, body: JSON.stringify({ error: `Falta o es inválido el parámetro 'market'. Válidos: ${MERCADOS_VALIDOS.join(", ")}` }) };
  }
  if (!leagueId) return { statusCode: 400, body: JSON.stringify({ error: "Falta el parámetro 'leagueId'." }) };

  const storeJobs = getStore("log-historico-jobs");
  const storePartidos = getStore("partidos-completos");
  const clave = claveJob(market, leagueId);

  const existente = await storeJobs.get(clave, { type: "json" }).catch(() => null);
  if (existente && !existente.terminado) {
    return { statusCode: 200, body: JSON.stringify({ mensaje: "Ya hay un job en curso para esta combinación.", clave, progreso: `${existente.cursor}/${existente.fixtureIds.length}` }) };
  }

  const partidos = await obtenerTodosLosFinalizados(storePartidos, leagueId);
  if (!partidos.length) {
    return { statusCode: 200, body: JSON.stringify({ error: "sin_partidos", message: "No se encontraron partidos finalizados para esta liga en nuestra base." }) };
  }

  const job = {
    clave, market, leagueId,
    fixtureIds: partidos.map(p => p.fixture.id),
    cursor: 0,
    guardados: 0, yaExistian: 0,
    saltados: { sin_resultado_real: 0, error_calculo: 0, insuficiente: 0 },
    muestraErrores: [],
    terminado: false, iniciado: new Date().toISOString()
  };
  await storeJobs.setJSON(clave, job);

  return {
    statusCode: 200,
    body: JSON.stringify({
      mensaje: "Backfill del log histórico iniciado. La función programada lo va a ir completando sola en tandas.",
      clave, n_encontrados: partidos.length,
      tandas_estimadas: Math.ceil(partidos.length / 3)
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
