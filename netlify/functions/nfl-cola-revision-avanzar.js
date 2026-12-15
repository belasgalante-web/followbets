// Vacía sola, de a poco, la cola de revisión NFL (cola-revision-nfl) — partes de partidos
// y listas de temporada que fallaron antes y agotaron los reintentos en su momento. Antes
// esto había que dispararlo a mano abriendo nfl-backfill-admin.js?reprocesarCola=1 las
// veces que hiciera falta; esta función hace lo mismo pero sola, con su propio cron
// (netlify.toml), así que un fallo transitorio (o el reset diario de cuota de la API) se
// autorepara en minutos sin que nadie tenga que acordarse de nada.
//
// TOPE_POR_CORRIDA más chico que el del disparo manual (nfl-backfill-admin.js): acá no hay
// nadie mirando la respuesta para volver a intentar si algo se corta, así que conviene ir
// más conservador con el tiempo de ejecución — sobre todo porque una entrada que TODAVÍA
// falla puede tardar hasta ~6s (agota los 5 intentos de pedirConReintento), y varias de esas
// seguidas podrían acercarse al límite de tiempo de una función de Netlify.

const { getStore, connectLambda } = require("@netlify/blobs");
const { reprocesarColaNFL } = require("./lib/nfl-cola-revision");

const TOPE_POR_CORRIDA = 8;

exports.handler = async function (event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return responder(500, { error: "Falta configurar API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const store = getStore("nfl-historico");

  try {
    const resultado = await reprocesarColaNFL(store, headers, TOPE_POR_CORRIDA);
    return responder(200, resultado);
  } catch (err) {
    return responder(502, { error: "Falló el drenaje automático de la cola.", detalle: err.message, stack: (err.stack || "").split("\n").slice(0, 5).join(" | ") });
  }
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
