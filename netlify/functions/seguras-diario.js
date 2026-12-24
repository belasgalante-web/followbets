// Función programada — todos los días a las 17:00 de Argentina (20:00 UTC) arma la lista
// de "Líneas bankers" (Picks; internamente "seguras") para MAÑANA: por equipo y mercado, la línea más alta superada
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
  // Corre a las 17:00 y arma las líneas de MAÑANA (pedido de Daniel, 20/12/2026). Si el día
  // en curso quedó sin armar (ej. la función no corrió), lo completa también.
  const hoy = fechaArgentina();
  const manana = fechaArgentina(new Date(Date.now() + 86400000));
  // NBA y jugadores: van en una función de fondo, que tiene más tiempo.
  await fetch(`${process.env.URL || "https://followbets.netlify.app"}/.netlify/functions/bankers-extra-background?fecha=${manana}&rearmar=1`, { method: "POST" }).catch(() => {});
  try {
    const inicio = Date.now();
    const docM = await generarDia(manana, headers, 20000);
    const docH = await generarDia(hoy, headers, Math.max(1000, 24000 - (Date.now() - inicio)));
    const cuenta = d => ({ completo: d.completo, partidos: Object.keys(d.partidos).length, lineas: Object.values(d.partidos).reduce((s, p) => s + p.candidatos.length, 0) });
    return responder(200, { [manana]: cuenta(docM), [hoy]: cuenta(docH) });
  } catch (err) {
    return responder(502, { error: "Falló la generación de Seguras del día.", detalle: err.message });
  }
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
