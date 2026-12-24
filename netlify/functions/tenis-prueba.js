// TEMPORAL (versión de prueba): adelanta la carga del historial (?anio=). Se borra antes de publicar.
const { connectLambda, getStore } = require("@netlify/blobs");
exports.handler = async ev => {
  const p = ev.queryStringParameters || {};
  if (p.limpiar) { connectLambda(ev); const s = getStore("tenis"), k = (await s.list()).blobs.map(b => b.key).filter(x => /^(anio:|jugadores$|carga$)/.test(x)); for (const x of k) await s.delete(x); return { statusCode: 200, body: JSON.stringify(k) }; }
  if (p.nombres) { connectLambda(ev); const s = getStore("tenis"), o = {}, l = [];
    for (let a = 2020; a <= 2026; a++) l.push(await s.get(`a:${a}`, { type: "json" }));
    const h = require("./lib/tenis-comun").historial(l.filter(Boolean)), todos = h.todos(); let raros = [];
    todos.forEach(x => { const n = x.liga.nombre; if (!/^(Australian Open|Roland Garros|French Open|Wimbledon|US Open) · /.test(n)) { if (x.cinco) o["5 sets raro " + n] = 1; return; }
      if (x.ronda === "Clasificación") return; const k = x.inicio.slice(0, 4) + " " + n + (x.cinco ? " 5" : " 3"); (o[k] = o[k] || {})[x.ronda] = (o[k][x.ronda] || 0) + 1;
      if (/Cuartos/.test(x.ronda) && x.inicio < "2022") raros.push([x.inicio, n, x.local.corto, x.visitante.corto, x.cuartosLocal.join(""), x.cuartosVisitante.join("")].join(" ")); });
    return { statusCode: 200, body: JSON.stringify({ total: h.total, o, raros }) }; }
  if (!/^202[0-6]$/.test(p.anio || "")) return { statusCode: 400, body: "anio" };
  return require("./tenis-guardar").handler(ev);
};
