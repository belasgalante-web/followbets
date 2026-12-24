// TEMPORAL: mide lo que trae ESPN de tenis. Se borra antes de publicar.
const B = "https://site.api.espn.com/apis/site/v2/sports/tennis";
exports.handler = async ev => {
  const p = ev.queryStringParameters || {}, liga = p.liga === "wta" ? "wta" : "atp";
  if (!/^\d{8}(-\d{8})?$/.test(p.f || "")) return { statusCode: 400, body: "f" };
  const t = Date.now(), r = await fetch(`${B}/${liga}/scoreboard?limit=500&dates=${p.f}`), txt = await r.text(), j = JSON.parse(txt);
  const out = { st: r.status, kb: Math.round(txt.length / 1024), ms: Date.now() - t, ev: (j.events || []).map(e => {
    const g = {}; (e.groupings || []).forEach(x => { const c = x.competitions || [], fin = c.filter(y => y.status.type.completed);
      g[x.grouping.slug] = [c.length, fin.length, fin.filter(y => (y.competitors || []).every(k => (k.linescores || []).length)).length, c.length ? c[0].date.slice(0, 10) + ">" + c[c.length - 1].date.slice(0, 10) : ""]; });
    return [e.id, e.name, e.date.slice(0, 10), e.endDate.slice(0, 10), e.major, g]; }) };
  if (p.m) { const cs = (j.events || []).flatMap(e => (e.groupings || []).flatMap(x => x.competitions || [])); const st = {}, ro = {}; cs.forEach(c => { const k = c.status.type.name + "|" + c.status.type.detail; st[k] = (st[k] || 0) + 1; ro[c.round && c.round.displayName] = 1; }); out.st2 = st; out.ro = Object.keys(ro); out.m = cs.filter(c => /singles/.test(c.type.slug)).slice(-1)[0]; out.raros = cs.filter(c => !/^(STATUS_FINAL|STATUS_SCHEDULED)$/.test(c.status.type.name)).slice(0, 3).map(c => [c.status, c.notes, c.competitors.map(k => [k.winner, k.linescores])]); }
  return { statusCode: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify(out) };
};
