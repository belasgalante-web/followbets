// Reindexado — para correr a mano (no programada) UNA vez, después de este deploy.
// El backfill que ya venía corriendo guardó partidos con la versión anterior de
// guardarLotePartidos (sin índice por equipo, o sin rivalId en el índice). Esta función
// relee todo lo que ya está guardado como "partido:*" y lo vuelve a pasar por
// guardarLotePartidos para construir/reparar los índices — no vuelve a pedirle nada a
// la API, todo sale de nuestra propia base.
//
// Resumible: si no hay miles de partidos en una sola corrida, sigue sola con el cursor
// guardado. Es segura de llamar de nuevo si ya terminó (no hace nada).

const { getStore, connectLambda } = require("@netlify/blobs");
const { guardarLotePartidos } = require("./lib/partidos-comun");

const TAMANO_LOTE_LECTURA = 40; // lecturas en paralelo por tanda
const TOPE_CLAVES_POR_CORRIDA = 100; // bajado de 400 por el mismo motivo que el backfill

async function listarTodasLasClaves(store, prefix) {
  let todas = [];
  let cursor;
  do {
    const resultado = await store.list({ prefix, cursor });
    todas = todas.concat(resultado.blobs.map(b => b.key));
    cursor = resultado.cursor;
  } while (cursor);
  // Orden estable y explícito — sin esto, no hay garantía de que la lista salga en el
  // mismo orden entre una tanda del reindex y la siguiente (cada tanda es una
  // invocación separada de la función, que vuelve a pedir la lista de cero). Si el
  // orden se corre entre tandas, algunas claves pueden caer justo en la costura entre
  // dos tandas y no procesarse en NINGUNA — es la explicación más probable de por qué
  // el índice de una liga entera puede quedar vacío aunque el reindex diga "terminado".
  todas.sort();
  return todas;
}

async function porLotes(items, tamano, fn) {
  const resultados = [];
  for (let i = 0; i < items.length; i += tamano) {
    const lote = items.slice(i, i + tamano);
    resultados.push(...await Promise.all(lote.map(fn)));
  }
  return resultados;
}

exports.handler = async function (event) {
  connectLambda(event);
  const store = getStore("partidos-completos");
  const forzar = (event.queryStringParameters || {}).forzar === "1";

  try {
    let cursor = await store.get("reindex:cursor", { type: "json" }).catch(() => null);
    if (!cursor || forzar) cursor = { procesados: 0, terminado: false };
    if (cursor.terminado) {
      return responder(200, { mensaje: "Reindex ya terminado. Agregá ?forzar=1 a la URL si guardaste partidos nuevos y querés forzar de nuevo." });
    }

    const todasLasClaves = await listarTodasLasClaves(store, "partido:");
    const clavesPendientes = todasLasClaves.slice(cursor.procesados, cursor.procesados + TOPE_CLAVES_POR_CORRIDA);

    if (!clavesPendientes.length) {
      cursor.terminado = true;
      await store.setJSON("reindex:cursor", cursor);
      return responder(200, { mensaje: "Reindex terminado.", total: todasLasClaves.length });
    }

    const partidos = await porLotes(clavesPendientes, TAMANO_LOTE_LECTURA, clave => store.get(clave, { type: "json" }).catch(() => null));
    await guardarLotePartidos(store, partidos.filter(Boolean));

    cursor.procesados += clavesPendientes.length;
    const terminado = cursor.procesados >= todasLasClaves.length;
    cursor.terminado = terminado;
    await store.setJSON("reindex:cursor", cursor);

    return responder(200, { progreso: `${cursor.procesados}/${todasLasClaves.length}`, terminado });
  } catch (err) {
    return responder(502, { error: "Falló la corrida de reindex.", detalle: err.message });
  }
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
