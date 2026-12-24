// TEMPORAL (versión de prueba): adelanta la carga del historial (?anio=). Se borra antes de publicar.
const { connectLambda, getStore } = require("@netlify/blobs");
exports.handler = async ev => {
  const p = ev.queryStringParameters || {};
  if (p.limpiar) { connectLambda(ev); const s = getStore("tenis"), k = (await s.list()).blobs.map(b => b.key).filter(x => /^(anio:|jugadores$|carga$)/.test(x)); for (const x of k) await s.delete(x); return { statusCode: 200, body: JSON.stringify(k) }; }
  if (!/^202[0-6]$/.test(p.anio || "")) return { statusCode: 400, body: "anio" };
  return require("./tenis-guardar").handler(ev);
};
