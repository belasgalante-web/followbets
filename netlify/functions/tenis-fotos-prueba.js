// TEMPORAL: mide cuántos jugadores tienen foto en ESPN. Se borra antes de publicar.
const { connectLambda, getStore } = require("@netlify/blobs");
const T = require("./lib/tenis-comun");
exports.handler = async ev => {
  connectLambda(ev);
  const p = ev.queryStringParameters || {}, s = getStore("tenis"), l = await Promise.all([2025, 2026].map(a => s.get(`a:${a}`, { type: "json" })));
  const h = T.historial(l), lista = h.lista(1), tr = h.todos(), out = {}, cuadro = new Map(), n = new Map();
  tr.forEach(x => [x.local, x.visitante].forEach(j => { n.set(j.id, (n.get(j.id) || 0) + 1); if (x.ronda !== "Clasificación") cuadro.set(j.id, (cuadro.get(j.id) || 0) + 1); }));
  const js = lista.map(x => ({ id: x[0], nom: x[1], wta: x[5] })).slice(0, 1400), foto = new Map();
  const url = id => `https://a.espncdn.com/i/headshots/tennis/players/full/${id - T.BASE}.png`;
  const ver = async j => { try { const r = await fetch(url(j.id), { method: "HEAD", signal: AbortSignal.timeout(4000) }); foto.set(j.id, [r.status, Number(r.headers.get("content-length") || 0)]); } catch (e) { foto.set(j.id, [0, 0]); } };
  for (let i = 0; i < js.length; i += 100) await Promise.all(js.slice(i, i + 100).map(ver));
  const si = j => (foto.get(j.id) || [])[0] === 200;
  for (const w of [0, 1]) { const g = js.filter(j => !!j.wta === !!w); for (const c of [50, 100, 200, 300, 500]) out[`${w ? "WTA" : "ATP"} los ${c} con más partidos`] = `${g.slice(0, c).filter(si).length}/${Math.min(c, g.length)}`; out[(w ? "WTA" : "ATP") + " sin foto (primeros)"] = g.filter(j => !si(j)).slice(0, 40).map(j => j.nom).join(", "); }
  let ap = 0, con = 0, dos = 0, tot = 0; tr.filter(x => x.ronda !== "Clasificación").forEach(x => { const a = si(x.local), b = si(x.visitante); ap += 2; con += a + b; tot++; dos += a && b; });
  out.cuadroPrincipal = { apariciones: ap, conFoto: con, partidos: tot, losDos: dos };
  const cod = {}, tam = {}; foto.forEach(([c, t]) => { cod[c] = (cod[c] || 0) + 1; if (c === 200) tam[t] = (tam[t] || 0) + 1; });
  out.codigos = cod; out.tamaniosRepetidos = Object.entries(tam).filter(([, c]) => c > 2).slice(0, 5); out.ejemplos = js.filter(si).slice(0, 6).map(j => j.nom + " " + url(j.id));
  return { statusCode: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify(out, null, 1) };
};
