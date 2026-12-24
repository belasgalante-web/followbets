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
  const norm = t => String(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[-'’.]/g, " ").replace(/ø/gi, "o").replace(/ł/gi, "l").replace(/đ/gi, "d").toLowerCase().replace(/\s+/g, " ").trim();
  const wiki = new Map(), sabe = new Set(), err = [];
  await Promise.all([["P536", 0], ["P597", 1]].map(async ([prop, w]) => {
    const q = `SELECT ?l ?img WHERE { ?p wdt:${prop} ?id; wdt:P569 ?n. FILTER(?n > "1978-01-01T00:00:00Z"^^xsd:dateTime) ?p rdfs:label|skos:altLabel ?l. FILTER(LANG(?l) = "en") OPTIONAL { ?p wdt:P18 ?img } }`;
    try { const r = await fetch("https://query.wikidata.org/sparql?format=json&query=" + encodeURIComponent(q), { headers: { "User-Agent": "FollowBets/1.0 (prueba de cobertura)" } });
      const d = await r.json(); d.results.bindings.forEach(b => { const k = w + norm(b.l.value); sabe.add(k); if (b.img && !wiki.has(k)) wiki.set(k, b.img.value); }); } catch (e) { err.push(prop + " " + e.message); }
  }));
  const cual = p.f || "las dos", espn = j => (foto.get(j.id) || [])[0] === 200, enWiki = j => wiki.has((j.wta ? 1 : 0) + norm(j.nom || j.nombre));
  const wtaDe = new Map(js.map(j => [j.id, j])); const compl = j => wtaDe.get(j.id) || j;
  out.fuente = cual; out.wikidata = { nombres: sabe.size, conFoto: wiki.size, err };
  const si = j0 => { const j = compl(j0); return cual === "wiki" ? enWiki(j) : espn(j) || enWiki(j); };
  for (const w of [0, 1]) { const g = js.filter(j => !!j.wta === !!w); for (const c of [50, 100, 200, 300, 500]) out[`${w ? "WTA" : "ATP"} los ${c} con más partidos`] = `${g.slice(0, c).filter(si).length}/${Math.min(c, g.length)}`; out[(w ? "WTA" : "ATP") + " sin foto (primeros)"] = g.filter(j => !si(j)).slice(0, 40).map(j => j.nom).join(", "); }
  let ap = 0, con = 0, dos = 0, tot = 0; tr.filter(x => x.ronda !== "Clasificación").forEach(x => { const a = si(x.local), b = si(x.visitante); ap += 2; con += a + b; tot++; dos += a && b; });
  out.cuadroPrincipal = { apariciones: ap, conFoto: con, partidos: tot, losDos: dos };
  const cod = {}, tam = {}; foto.forEach(([c, t]) => { cod[c] = (cod[c] || 0) + 1; if (c === 200) tam[t] = (tam[t] || 0) + 1; });
  out.codigos = cod; out.tamaniosRepetidos = Object.entries(tam).filter(([, c]) => c > 2).slice(0, 5); out.ejemplos = js.filter(j => enWiki(j) && !espn(j)).slice(0, 24).map(j => j.nom + " " + wiki.get((j.wta ? 1 : 0) + norm(j.nom)));
  return { statusCode: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify(out, null, 1) };
};
