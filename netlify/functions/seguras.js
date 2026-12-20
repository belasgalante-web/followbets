// Endpoint que lee la app para "Seguras del día" (Picks).
//   GET ?fecha=YYYY-MM-DD   (por defecto, hoy en Argentina)
// Devuelve las líneas del día ordenadas de la más segura a la menos segura, cada una con
// su partido y, si el partido ya empezó, su resultado (vivo / se cumplió / no se cumplió).
// Si la lista de hoy todavía no está completa (la función programada no corrió o se cortó),
// sigue generándola acá con un presupuesto chico; la app vuelve a pedir si completo:false.

const { connectLambda } = require("@netlify/blobs");
const { generarDia, resolverResultados, leerDia } = require("./lib/seguras-generar");
const { fechaArgentina } = require("./lib/seguras-comun");

exports.handler = async function (event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return responder(500, { error: "Falta configurar API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const params = event.queryStringParameters || {};
  const hoy = fechaArgentina();
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(params.fecha || "") ? params.fecha : hoy;

  try {
    const inicio = Date.now();
    let doc = await leerDia(fecha);
    // Solo se genera para hoy (o si piden regenerar a mano con &generar=1).
    if ((!doc || !doc.completo) && (fecha === hoy || params.generar === "1")) {
      doc = await generarDia(fecha, headers, 6500);
    }
    if (!doc) return responder(200, { fecha, completo: true, items: [], resumen: { ok: 0, ko: 0, total: 0 } });
    // Si ya se usó buena parte del tiempo armando la lista, los resultados quedan para el próximo pedido.
    if (Date.now() - inicio < 5000) doc = await resolverResultados(doc, headers, params.forzar === "1");

    const items = [];
    Object.values(doc.partidos).forEach(p => p.candidatos.forEach(c => items.push({ partido: p.info, ...c })));
    items.sort((a, b) => b.puntaje - a.puntaje || b.t - a.t);
    const ok = items.filter(x => x.resultado && x.resultado.estado === "ok").length;
    const ko = items.filter(x => x.resultado && x.resultado.estado === "ko").length;
    return responder(200, { fecha, completo: doc.completo, generado: doc.generado, items, resumen: { ok, ko, total: items.length } });
  } catch (err) {
    return responder(502, { error: "No se pudo armar Seguras del día.", detalle: err.message });
  }
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
