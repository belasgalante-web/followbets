// Solo lectura — chequea el progreso del reindex sin procesar nada. Existe aparte de
// partidos-reindex.js porque esa SÍ es una función programada, y las funciones
// programadas no muestran nada legible cuando se las visita a mano desde el navegador
// (aunque funcionen bien solas, corriendo cada 2 minutos). Esta, al no estar programada,
// sí responde normal.

const { getStore, connectLambda } = require("@netlify/blobs");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const store = getStore("partidos-completos");
  const cursor = await store.get("reindex:cursor", { type: "json" }).catch(() => null);

  if (!cursor) {
    return { statusCode: 200, body: JSON.stringify({ mensaje: "Todavía no arrancó ningún reindex (o el cursor no se guardó)." }) };
  }
  return { statusCode: 200, body: JSON.stringify(cursor) };
}

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
