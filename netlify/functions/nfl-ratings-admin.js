// Acciones manuales sobre los ratings Elo de NFL (store "nfl-elo"): consulta de estado
// (?estado=1) y reset total (?reset=1).
//
// Por qué este archivo existe separado de nfl-ratings-avanzar.js: esa función tiene un cron
// (netlify.toml, "*/3 * * * *"), y Netlify BLOQUEA las llamadas manuales directas por URL
// a una función programada — devuelve una respuesta vacía en vez de ejecutar el handler.
// Antes estas acciones vivían como parámetros de query de nfl-ratings-avanzar.js (?reset=1,
// ?estado=1) y funcionaban bien porque esa función todavía no tenía cron — dejaron de ser
// invocables el día que se agregó el schedule en el último deploy, mismo problema que ya
// habíamos resuelto para nfl-backfill.js / nfl-backfill-admin.js y que se nos había pasado
// aplicar acá. Esta función SIN cron es la que queda para todo lo que se dispara a mano.

const { getStore, connectLambda } = require("@netlify/blobs");

async function reset(storeElo) {
  const prefijos = ["equipo:", "historial:"];
  let total = 0;
  for (const prefix of prefijos) {
    let cursorPagina;
    do {
      const pagina = await storeElo.list({ prefix, cursor: cursorPagina });
      await Promise.all(pagina.blobs.map(b => storeElo.delete(b.key)));
      total += pagina.blobs.length;
      cursorPagina = pagina.cursor;
    } while (cursorPagina);
  }
  await storeElo.delete("cursor");
  return total;
}

async function estado(storeElo) {
  let claves = [];
  let cursorPagina;
  do {
    const pagina = await storeElo.list({ prefix: "equipo:", cursor: cursorPagina });
    claves.push(...pagina.blobs.map(b => b.key));
    cursorPagina = pagina.cursor;
  } while (cursorPagina);
  const ratings = await Promise.all(claves.map(k => storeElo.get(k, { type: "json" })));
  ratings.sort((a, b) => b.elo - a.elo);
  const cursor = await storeElo.get("cursor", { type: "json" });
  return { cursor, cantidadEquipos: ratings.length, ranking: ratings };
}

exports.handler = async function (event) {
  connectLambda(event);
  const storeElo = getStore("nfl-elo");
  const params = event.queryStringParameters || {};

  if (params.reset === "1") {
    try {
      const borrados = await reset(storeElo);
      return responder(200, { mensaje: "Reset de ratings completo.", clavesBorradas: borrados });
    } catch (err) {
      return responder(502, { error: "Falló el reset.", detalle: err.message, stack: (err.stack || "").split("\n").slice(0, 5).join(" | ") });
    }
  }

  if (params.estado === "1") {
    try {
      return responder(200, await estado(storeElo));
    } catch (err) {
      return responder(502, { error: "Falló la consulta de estado.", detalle: err.message, stack: (err.stack || "").split("\n").slice(0, 5).join(" | ") });
    }
  }

  return responder(400, { error: "Falta indicar una acción: ?reset=1 o ?estado=1." });
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
