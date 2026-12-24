// MLB: historial (Retrosheet, archivo mlb-historial.json) y traducción de ESPN, con la misma forma que
// usan las demás ligas de básquet/NBA en el frontend. Sin red: se puede probar solo.
//
// Ids: 4.000.000.000 + id de ESPN (equipos y partidos nuevos) o + 1.AAMMDD.LLN (historial: fecha, equipo
// local y número de partido del día; el historial no trae ids de ESPN).
// Historial: se genera con los "game logs" de Retrosheet (github.com/chadwickbureau/retrosheet), que
// piden citar la fuente: el aviso está al pie de H2H, Líneas y Estadísticas de equipo.

const BASE = 4000000000, HIST = 1000000000;
const H = require("./mlb-historial.json");
const ULTIMA = H.partidos[H.partidos.length - 1][1].slice(0, 8);
const EQUIPOS = {};
[[1,"BAL","Baltimore Orioles","Orioles"],[2,"BOS","Boston Red Sox","Red Sox"],[3,"LAA","Los Angeles Angels","Angels"],[4,"CHW","Chicago White Sox","White Sox"],[5,"CLE","Cleveland Guardians","Guardians"],
 [6,"DET","Detroit Tigers","Tigers"],[7,"KC","Kansas City Royals","Royals"],[8,"MIL","Milwaukee Brewers","Brewers"],[9,"MIN","Minnesota Twins","Twins"],[10,"NYY","New York Yankees","Yankees"],
 [11,"ATH","Athletics","Athletics"],[12,"SEA","Seattle Mariners","Mariners"],[13,"TEX","Texas Rangers","Rangers"],[14,"TOR","Toronto Blue Jays","Blue Jays"],[15,"ATL","Atlanta Braves","Braves"],
 [16,"CHC","Chicago Cubs","Cubs"],[17,"CIN","Cincinnati Reds","Reds"],[18,"HOU","Houston Astros","Astros"],[19,"LAD","Los Angeles Dodgers","Dodgers"],[20,"WSH","Washington Nationals","Nationals"],
 [21,"NYM","New York Mets","Mets"],[22,"PHI","Philadelphia Phillies","Phillies"],[23,"PIT","Pittsburgh Pirates","Pirates"],[24,"STL","St. Louis Cardinals","Cardinals"],[25,"SD","San Diego Padres","Padres"],
 [26,"SF","San Francisco Giants","Giants"],[27,"COL","Colorado Rockies","Rockies"],[28,"MIA","Miami Marlins","Marlins"],[29,"ARI","Arizona Diamondbacks","D-backs"],[30,"TB","Tampa Bay Rays","Rays"]]
  .forEach(([id, abr, nombre, corto]) => { EQUIPOS[id] = { id: BASE + id, nombre, corto, abr, logo: `https://a.espncdn.com/i/teamlogos/mlb/500-dark/scoreboard/${abr.toLowerCase()}.png`, color: null }; });
const DIVISIONES = [["Americana · Este", [1,2,10,14,30]], ["Americana · Central", [4,5,6,7,9]], ["Americana · Oeste", [3,11,12,13,18]],
  ["Nacional · Este", [15,20,21,22,28]], ["Nacional · Central", [8,16,17,23,24]], ["Nacional · Oeste", [19,25,26,27,29]]];
const RONDAS = { 3: "Wild Card", 4: "Serie Divisional", 5: "Serie de Campeonato", 6: "Serie Mundial" };
const liga = ronda => ({ id: "mlb", nombre: ronda ? `MLB · ${ronda}` : "MLB", pais: "", flag: "https://media.api-sports.io/flags/us.svg" });

const carreras = s => [...s].map(c => parseInt(c, 16));
const suma = (l, n) => l.slice(0, n).reduce((a, b) => a + b, 0);
// Fila del archivo: [id, "AAAAMMDD"+D|N+nº, ronda, local, visitante, cl, cv, entradas local, entradas visitante, hits l, v, errores l, v, abridor l, v]
function inicioDe(f) {
  const d = f[1], hora = (d[8] === "D" ? 17 : 23) + (d[9] === "2" ? 3 : 0); // la hora exacta no figura: día o noche
  return new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), hora)).toISOString();
}
function deHistorial(f) {
  return {
    id: String(BASE + f[0]), inicio: inicioDe(f), estado: "FT", texto: null, liga: liga(RONDAS[f[2]]), local: EQUIPOS[f[3]], visitante: EQUIPOS[f[4]], pl: f[5], pv: f[6],
    cuartosLocal: carreras(f[7]), cuartosVisitante: carreras(f[8]), hl: f[9], hv: f[10], el: f[11], ev: f[12], abridorLocal: H.abridores[f[13]], abridorVisitante: H.abridores[f[14]], sinHora: true
  };
}
// Lo que usan H2H, Líneas y Resultados. est: carreras de la 1ª entrada y de las primeras 5.
function paraHistorial(x) {
  const l = x.cuartosLocal, v = x.cuartosVisitante, r = { id: Number(x.id), inicio: x.inicio, tipo: null, liga: x.liga, local: x.local.id, visitante: x.visitante.id };
  if (x.estado !== "FT") return r;
  const est = {};
  if (v.length >= 5 && l.length >= 4) [[x.local.id, l], [x.visitante.id, v]].forEach(([id, q]) => { est[id] = { c5: suma(q, 5), c1: q[0] }; });
  return { ...r, pl: x.pl, pv: x.pv, periodos: v.length, corto: v.length < 9, est };
}
const conNombres = (r, partidos) => { const equipos = {}; partidos.forEach(p => [p.local, p.visitante].forEach(e => { equipos[e.id] = e; })); return { ...r, equipos }; };

// ---------- Partidos nuevos guardados (blob mlb/nuevos, los junta mlb-guardar.js) ----------
// Fila: [id de ESPN, inicio, ronda (2 = temporada regular), local, visitante, cl, cv, entradas l, v, hits l, v, errores l, v, abridor l, v]
let NUEVOS = [];
const diaDe = iso => iso.slice(0, 10).replace(/-/g, "");
const usarNuevos = filas => { NUEVOS = (filas || []).filter(f => diaDe(f[1]) > ULTIMA); };
const aFila = x => [Number(x.id) - BASE, x.inicio, x.ronda, x.local.id - BASE, x.visitante.id - BASE, x.pl, x.pv, ...[x.cuartosLocal, x.cuartosVisitante].map(l => l.map(n => Math.min(n, 15).toString(16)).join("")), x.hl, x.hv, x.el, x.ev, x.abridorLocal, x.abridorVisitante];
const deFila = f => ({
  id: String(BASE + f[0]), inicio: f[1], estado: "FT", texto: null, liga: liga(f[2] === 2 ? null : RONDAS[f[2]] || "Playoffs"), local: EQUIPOS[f[3]], visitante: EQUIPOS[f[4]], pl: f[5], pv: f[6],
  cuartosLocal: carreras(f[7]), cuartosVisitante: carreras(f[8]), hl: f[9], hv: f[10], el: f[11], ev: f[12], abridorLocal: f[13], abridorVisitante: f[14]
});
const nuevoPorId = id => { const f = NUEVOS.find(x => x[0] === Number(id) - BASE); return f ? deFila(f) : null; };
// Una pasada del guardado. d: {leer, guardar, dia(AAAA-MM-DD) → partidos ya traducidos}. ayer: último día
// (del este de EE. UU.) que ya puede estar completo. Se pone al día solo: hasta 12 días por pasada, y
// vuelve a mirar el último cerrado por si hubo correcciones.
async function guardarNuevos(d, ayer, sumarDias) {
  const g = await d.leer() || { hasta: `${ULTIMA.slice(0, 4)}-${ULTIMA.slice(4, 6)}-${ULTIMA.slice(6)}`, partidos: [] };
  const mapa = new Map(g.partidos.map(f => [f[0], f])), antes = JSON.stringify(g);
  let dia = g.hasta, cierra = true;
  for (let i = 0; i < 12 && dia <= ayer; i++, dia = sumarDias(dia, 1)) {
    const l = await d.dia(dia);
    l.filter(x => x.estado === "FT" && x.pl !== null && x.pv !== null && x.cuartosVisitante.length && diaDe(x.inicio) > ULTIMA).forEach(x => mapa.set(Number(x.id) - BASE, aFila(x)));
    // Con partidos sin terminar el día queda abierto; a los 3 días se da por cerrado igual.
    if (l.some(x => x.estado === "NS" || enJuego(x.estado)) && dia > sumarDias(ayer, -3)) cierra = false;
    if (cierra) g.hasta = dia;
  }
  g.partidos = [...mapa.values()].sort((a, b) => a[1].localeCompare(b[1]));
  if (JSON.stringify(g) !== antes) await d.guardar(g);
  return { hasta: g.hasta, partidos: g.partidos.length };
}

const delDia = fecha => H.partidos.filter(f => f[1].startsWith(fecha.replace(/-/g, ""))).map(deHistorial);
const porId = id => { const f = H.partidos.find(x => x[0] === Number(id) - BASE); return f ? deHistorial(f) : null; };
// Del más nuevo al más viejo. rival: solo los cruces.
function ultimos(equipo, antes, cuantos, rival) {
  const e = equipo - BASE, r = rival ? rival - BASE : null, out = [], corte = antes || "9";
  for (let i = NUEVOS.length - 1; i >= 0 && out.length < cuantos; i--) {
    const f = NUEVOS[i];
    if (f[1] < corte && ((f[3] === e && (!r || f[4] === r)) || (f[4] === e && (!r || f[3] === r)))) out.push(deFila(f));
  }
  for (let i = H.partidos.length - 1; i >= 0 && out.length < cuantos; i--) {
    const f = H.partidos[i];
    if ((f[3] === e && (!r || f[4] === r)) || (f[4] === e && (!r || f[3] === r))) { const x = deHistorial(f); if (x.inicio < corte) out.push(x); }
  }
  return out;
}
function posiciones() {
  // Temporada en curso en cuanto hay partidos guardados; si no, la última del historial.
  const regular = NUEVOS.filter(f => f[2] === 2), anio = regular.length ? regular[regular.length - 1][1].slice(0, 4) : ULTIMA.slice(0, 4), t = {};
  Object.keys(EQUIPOS).forEach(id => { t[id] = { g: 0, p: 0, dif: 0, u: [] }; });
  [...H.partidos, ...regular].filter(f => f[1].startsWith(anio) && f[2] === 2).forEach(f => [[f[3], f[5] - f[6]], [f[4], f[6] - f[5]]].forEach(([id, d]) => { const x = t[id]; x[d > 0 ? "g" : "p"]++; x.dif += d; x.u.push(d > 0); }));
  return DIVISIONES.map(([nombre, ids]) => ({
    nombre: `${nombre} ${anio}`,
    equipos: ids.map(id => { const x = t[id], u = x.u.slice(-10), g = u.filter(Boolean).length; return { id: BASE + id, corto: EQUIPOS[id].corto, logo: EQUIPOS[id].logo, g: x.g, p: x.p, pct: x.g / (x.g + x.p || 1), dif: x.dif, ult10: `${g}-${u.length - g}` }; })
      .sort((a, b) => b.pct - a.pct || b.dif - a.dif).map((e, i) => ({ ...e, pos: i + 1 }))
  }));
}

// ---------- ESPN (partidos nuevos y en vivo) ----------
const num = v => (v === null || v === undefined || v === "" || isNaN(Number(v))) ? null : Number(v);
const PARTE = { top: "▲", bot: "▼", bottom: "▼", mid: "Medio", middle: "Medio", end: "Fin" };
// c: competición (igual en la lista del día y en la ficha). Para que las apuestas a las primeras 5
// funcionen como una "mitad", hasta la 5ª entrada el estado es Q1 y desde la 6ª, Q3.
function deEspn(id, c, tipoTemporada) {
  const lado = h => (c.competitors || []).find(x => x.homeAway === h), l = lado("home"), v = lado("away");
  const L = l && EQUIPOS[Number(l.team.id)], V = v && EQUIPOS[Number(v.team.id)];
  if (!L || !V || tipoTemporada === 1) return null; // pretemporada y Juego de las Estrellas quedan afuera
  const st = c.status || {}, t = st.type || {}, n = Number(st.period) || 0;
  let estado = "NS", texto = null;
  if (/POSTPONED|SUSPENDED|DELAYED/.test(t.name) && t.state !== "in") [estado, texto] = ["PST", "Postergado"];
  else if (/CANCEL/.test(t.name)) [estado, texto] = ["CANC", "Cancelado"];
  else if (t.state === "post") estado = "FT";
  else if (t.state === "in") {
    const m = /^(top|bot|bottom|mid|middle|end)\s+(\d+)/i.exec(t.shortDetail || t.detail || "");
    estado = n > 5 ? "Q3" : "Q1";
    texto = m ? `${PARTE[m[1].toLowerCase()]} ${m[2]}ª` : /delay/i.test(t.name || t.shortDetail || "") ? "Demorado" : `${n || 1}ª`;
  }
  const jugado = estado === "FT" || t.state === "in", ent = x => jugado ? (x.linescores || []).map(y => num(y.value !== undefined ? y.value : y.displayValue) || 0) : [];
  const nota = ((c.notes || [])[0] || {}).headline || "";
  const ronda = tipoTemporada !== 3 ? 2 : /world series/i.test(nota) ? 6 : /championship|[an]lcs/i.test(nota) ? 5 : /division|[an]lds/i.test(nota) ? 4 : /wild card/i.test(nota) ? 3 : 9;
  const abre = x => { const p = (x.probables || []).find(y => y.name === "probableStartingPitcher") || (x.probables || [])[0]; return p && p.athlete ? p.athlete.displayName : null; };
  return {
    id: String(BASE + Number(id)), inicio: new Date(c.date).toISOString(), estado, texto, ronda, liga: liga(ronda === 2 ? null : RONDAS[ronda] || "Playoffs"), local: L, visitante: V,
    pl: jugado ? num(l.score) : null, pv: jugado ? num(v.score) : null, cuartosLocal: ent(l), cuartosVisitante: ent(v),
    hl: jugado ? num(l.hits) : null, hv: jugado ? num(v.hits) : null, el: jugado ? num(l.errors) : null, ev: jugado ? num(v.errors) : null, abridorLocal: abre(l), abridorVisitante: abre(v)
  };
}
const deLista = e => e.competitions && e.competitions[0] ? deEspn(e.id, e.competitions[0], e.season && e.season.type) : null;
const deFicha = d => { const h = d && d.header, c = h && h.competitions && h.competitions[0]; return c ? deEspn(h.id, c, h.season && h.season.type) : null; };
const enJuego = e => e === "Q1" || e === "Q3";

module.exports = { BASE, HIST, ULTIMA, EQUIPOS, delDia, porId, ultimos, posiciones, paraHistorial, conNombres, deLista, deFicha, enJuego, usarNuevos, nuevoPorId, guardarNuevos, aFila, H };
