// TEMPORAL (versión de prueba): adelanta la carga del historial (?anio=). Se borra antes de publicar.
const { connectLambda, getStore } = require("@netlify/blobs");
exports.handler = async ev => {
  const p = ev.queryStringParameters || {};
  if (p.limpiar) { connectLambda(ev); const s = getStore("tenis"), k = (await s.list()).blobs.map(b => b.key).filter(x => /^(anio:|jugadores$|carga$)/.test(x)); for (const x of k) await s.delete(x); return { statusCode: 200, body: JSON.stringify(k) }; }
  if (p.nombres) { connectLambda(ev); const s = getStore("tenis"), o = {};
    for (let a = 2020; a <= 2026; a++) { const g = await s.get(`a:${a}`, { type: "json" }); if (g) g.partidos.forEach(f => { const n = g.torneos[f[2]], gs = /^(Australian Open|Roland Garros|French Open|Wimbledon|US Open)$/.test(n); if (gs || (f[9] & 2) || /open$|garros|wimbledon/i.test(n) && /australian|garros|wimbledon|^u\.?s\.? /i.test(n)) { const k = [a, n, gs ? "GS" : "no", f[9] & 4 ? "WTA" : "ATP", f[9] & 2 ? 5 : 3, f[3] === "Clasificación" ? "clasif" : "cuadro"].join("|"); o[k] = (o[k] || 0) + 1; } }); }
    return { statusCode: 200, body: JSON.stringify(o, null, 1) }; }
  if (!/^202[0-6]$/.test(p.anio || "")) return { statusCode: 400, body: "anio" };
  return require("./tenis-guardar").handler(ev);
};
