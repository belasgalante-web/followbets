// Acciones manuales sobre la base histórica de NFL (store "nfl-historico"): reset total,
// reconciliación de cursor, y reproceso de la cola de partes fallidas.
//
// Por qué este archivo existe separado de nfl-backfill.js: esa función tiene un cron
// (netlify.toml, "*/3 * * * *"), y Netlify BLOQUEA las llamadas manuales directas por URL
// a una función programada — devuelve una respuesta vacía en vez de ejecutar el handler.
// Antes estas acciones vivían como parámetros de query de nfl-backfill.js (?reset=1,
// ?reconciliar=1, ?reprocesarCola=1) y funcionaban bien en su momento porque esa función
// todavía no tenía cron — dejaron de ser invocables el día que se agregó el schedule, sin
// que nos diéramos cuenta hasta ahora (la pantalla en blanco al probar ?reconciliar=1).
// Esta función SIN cron es la que queda para todo lo que se dispara a mano.

const { getStore, connectLambda } = require("@netlify/blobs");
const { claveColaRevisionNFL } = require("./lib/nfl-historico");
const { reprocesarColaNFL } = require("./lib/nfl-cola-revision");

// Tope alto para el disparo MANUAL — Daniel está mirando la respuesta y puede volver a
// abrir el link si queda algo pendiente. El cron automático (nfl-cola-revision-avanzar.js)
// usa un tope más chico para no arriesgarse al límite de tiempo de ejecución.
const TOPE_REPROCESO_MANUAL = 20;

// Borra TODO lo guardado hasta ahora en "nfl-historico" (partidos, índices y cursor) y
// arranca de cero. Uso manual y excepcional — nunca se llama desde el cron.
async function reset(store) {
  const prefijos = ["partido:", "equipo:", "jugador:", "jugador-perfil:", "liga-temporada:"];
  let total = 0;
  for (const prefix of prefijos) {
    let cursorPagina;
    do {
      const pagina = await store.list({ prefix, cursor: cursorPagina });
      await Promise.all(pagina.blobs.map(b => store.delete(b.key)));
      total += pagina.blobs.length;
      cursorPagina = pagina.cursor;
    } while (cursorPagina);
  }
  await store.delete("backfill-nfl:cursor");
  await store.delete(claveColaRevisionNFL());
  return total;
}

// Reconciliación: vuelve a poner el cursor de nfl-backfill en la temporada 2022 SIN borrar
// nada de lo ya guardado. nfl-backfill.js, al reprocesar cada temporada, filtra los
// partidos que ya están en el índice liga-temporada:{season} antes de pedir sus
// eventos/estadísticas — así que esto es barato: vuelve a pedir la lista de partidos de
// cada temporada, pero solo procesa lo que de verdad falta.
async function reconciliar(store) {
  const nuevoCursor = { temporadaIdx: 0, pendientes: null, terminado: false };
  await store.setJSON("backfill-nfl:cursor", nuevoCursor);
  return nuevoCursor;
}

exports.handler = async function (event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  const headers = { "x-apisports-key": API_KEY };
  const store = getStore("nfl-historico");
  const params = event.queryStringParameters || {};

  if (params.reset === "1") {
    try {
      const borrados = await reset(store);
      return responder(200, { mensaje: "Reset completo.", clavesBorradas: borrados });
    } catch (err) {
      return responder(502, { error: "Falló el reset.", detalle: err.message, stack: (err.stack || "").split("\n").slice(0, 5).join(" | ") });
    }
  }

  if (params.reconciliar === "1") {
    try {
      const cursor = await reconciliar(store);
      return responder(200, { mensaje: "Cursor reiniciado a la temporada 2022 para reconciliar. No se borró ningún partido guardado.", cursor });
    } catch (err) {
      return responder(502, { error: "Falló la reconciliación.", detalle: err.message, stack: (err.stack || "").split("\n").slice(0, 5).join(" | ") });
    }
  }

  if (params.reprocesarCola === "1") {
    if (!API_KEY) return responder(500, { error: "Falta configurar API_FOOTBALL_KEY." });
    try {
      const resultado = await reprocesarColaNFL(store, headers, TOPE_REPROCESO_MANUAL);
      return responder(200, resultado);
    } catch (err) {
      return responder(502, { error: "Falló el reproceso de la cola.", detalle: err.message, stack: (err.stack || "").split("\n").slice(0, 5).join(" | ") });
    }
  }

  return responder(400, { error: "Falta indicar una acción: ?reset=1, ?reconciliar=1 o ?reprocesarCola=1." });
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
