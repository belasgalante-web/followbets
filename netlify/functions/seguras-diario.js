// Función programada — todos los días a las 7:00 de Argentina (10:00 UTC) arma la lista
// de "Seguras del día" (Picks) para HOY: por equipo y mercado, la línea más alta superada
// en al menos el 80% de sus últimos 10 partidos en la misma condición. Ver
// lib/seguras-comun.js para el criterio y lib/seguras-generar.js para el guardado.
// Si no le alcanza el tiempo, deja el documento incompleto y la app lo termina al abrirse
// (seguras.js sigue desde donde quedó).

const { connectLambda } = require("@netlify/blobs");
const { generarDia } = require("./lib/seguras-generar");
const { fechaArgentina } = require("./lib/seguras-comun");

exports.handler = async function (event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return responder(500, { error: "Falta configurar API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const fecha = fechaArgentina();
  try {
    const doc = await generarDia(fecha, headers, 22000);
    const lineas = Object.values(doc.partidos).reduce((s, p) => s + p.candidatos.length, 0);
    return responder(200, { fecha, completo: doc.completo, partidos: Object.keys(doc.partidos).length, lineas });
  } catch (err) {
    return responder(502, { error: "Falló la generación de Seguras del día.", detalle: err.message });
  }
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
