// Prueba del 24/12/2026: ESPN contra API-Sports en Eagles–Texans. Descartable. No toca nada de la app.
const { extraerLineasJugadores } = require("./nfl-historico");
const { MERCADOS } = require("./bankers-extra");

const ESPN = "https://site.api.espn.com/apis/site/v2/sports/football/nfl";
const API = "https://v1.american-football.api-sports.io";
// demo: un partido ya terminado, para comparar que los números de las dos fuentes coincidan.
const PARTIDOS = {
  hoy: { fecha: "2026-12-24", local: "Philadelphia Eagles", visitante: "Houston Texans" },
  demo: { fecha: "2026-12-20", local: "Green Bay Packers", visitante: "Miami Dolphins" }
};
const CAMPOS = { pyds: "jn_pyds", comp: "jn_comp", ptd: "jn_ptd", ryds: "jn_ryds", acar: "jn_acar", recyds: "jn_recyds", rec: "jn_rec", td: "jn_td", tack: "jn_tack", sacks: "jn_sacks" };
const clave = n => String(n).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\b(jr|sr|ii|iii|iv)\b/g, "").replace(/[^a-z]/g, "");
const num = v => { const x = parseFloat(v); return isNaN(x) ? 0 : x; };
const json = async (url, headers) => {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(7000) });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
};

async function buscarIds(cual, headers) {
  const p = PARTIDOS[cual];
  const [e, a] = await Promise.all([
    json(`${ESPN}/scoreboard?dates=${p.fecha.replace(/-/g, "")}`),
    json(`${API}/games?date=${p.fecha}&timezone=America/Argentina/Buenos_Aires`, headers)
  ]);
  const ev = (e.events || []).find(x => x.competitions[0].competitors.some(c => c.homeAway === "home" && c.team.displayName === p.local));
  const g = (a.response || []).find(x => x.teams.home.name === p.local);
  return { espn: ev && ev.id, api: g && g.game.id, inicio: ev && ev.date };
}

async function leerEspn(id) {
  const d = await json(`${ESPN}/summary?event=${id}`), c = d.header.competitions[0], st = c.status || {};
  const lado = l => c.competitors.find(x => x.homeAway === l);
  const jugadores = {};
  const de = (e, cat, campo) => { const i = cat.keys.indexOf(campo); return i < 0 ? 0 : num(e.stats[i]); };
  ((d.boxscore && d.boxscore.players) || []).forEach(t => (t.statistics || []).forEach(cat => (cat.athletes || []).forEach(a => {
    const j = jugadores[clave(a.athlete.displayName)] || (jugadores[clave(a.athlete.displayName)] = { nombre: a.athlete.displayName });
    const sumar = (k, v) => { j[k] = (j[k] || 0) + v; };
    if (cat.name === "passing") { sumar("pyds", de(a, cat, "passingYards")); sumar("comp", de(a, cat, "completions/passingAttempts")); sumar("ptd", de(a, cat, "passingTouchdowns")); }
    if (cat.name === "rushing") { sumar("ryds", de(a, cat, "rushingYards")); sumar("acar", de(a, cat, "rushingAttempts")); sumar("td", de(a, cat, "rushingTouchdowns")); }
    if (cat.name === "receiving") { sumar("recyds", de(a, cat, "receivingYards")); sumar("rec", de(a, cat, "receptions")); sumar("td", de(a, cat, "receivingTouchdowns")); }
    if (cat.name === "defensive") { sumar("tack", de(a, cat, "totalTackles")); sumar("sacks", de(a, cat, "sacks")); }
  })));
  const tipo = (st.type && st.type.name) || "";
  const ultima = d.drives && d.drives.current && (d.drives.current.plays || []).slice(-1)[0];
  return { l: num(lado("home").score), v: num(lado("away").score), periodo: st.period || 0, reloj: st.displayClock || "", texto: (st.type && st.type.shortDetail) || "",
    final: !!(st.type && st.type.completed), empezo: (st.type && st.type.state) !== "pre" && tipo !== "", jugadores, jugada: ultima ? ultima.text : null };
}
async function leerApiPartido(id, headers) {
  const g = ((await json(`${API}/games?id=${id}`, headers)).response || [])[0];
  if (!g) throw new Error("sin partido");
  const s = g.game.status.short;
  return { l: num(g.scores.home.total), v: num(g.scores.away.total), periodo: { Q1: 1, Q2: 2, HT: 2, Q3: 3, Q4: 4, OT: 5, FT: 4, AOT: 5 }[s] || 0, reloj: g.game.status.timer || "", texto: g.game.status.long,
    final: ["FT", "AOT"].includes(s), empezo: s !== "NS" };
}
async function leerApiJugadores(id, headers) {
  const out = {};
  extraerLineasJugadores((await json(`${API}/games/statistics/players?id=${id}`, headers)).response).forEach(l => {
    const j = out[clave(l.nombre)] = { nombre: l.nombre };
    Object.entries(CAMPOS).forEach(([k, m]) => { j[k] = MERCADOS.nfl.find(x => x.k === m).v(l.estadisticas); });
  });
  return out;
}

// Registro: primera vez que cada fuente mostró cada valor. vistos["score|7-0"] = {e: ms, a: ms}.
// Lo que ya estaba en la primera lectura de una fuente no cuenta (no se sabe desde cuándo estaba).
function anotar(doc, fuente, grupo, valores, t) {
  const base = `${fuente}|${grupo}`, primera = !doc.iniciado[base];
  doc.iniciado[base] = doc.iniciado[base] || t;
  Object.entries(valores).forEach(([k, v]) => {
    const c = `${k}|${v}`, x = doc.vistos[c] || (doc.vistos[c] = {});
    if (x[fuente] === undefined) x[fuente] = primera ? 0 : t;
  });
}
const valoresPartido = x => (x.empezo ? { marcador: `${x.l}-${x.v}`, cuarto: x.periodo } : {});
const valoresJugadores = js => {
  const o = {};
  Object.entries(js).forEach(([k, j]) => ["pyds", "ryds", "recyds"].forEach(c => { if (j[c]) o[`${k}|${c}`] = j[c]; }));
  return o;
};
function resumen(doc) {
  const grupos = { marcador: [], jugadores: [] }, detalle = [];
  Object.entries(doc.vistos).forEach(([c, x]) => {
    const esMarcador = c.startsWith("marcador|");
    if (esMarcador && c !== "marcador|0-0") detalle.push({ valor: c.slice(9), e: x.e, a: x.a });
    if (!x.e || !x.a || c.startsWith("cuarto|") || c === "marcador|0-0") return;
    grupos[esMarcador ? "marcador" : "jugadores"].push(Math.round((x.a - x.e) / 1000));
  });
  const r = {};
  Object.entries(grupos).forEach(([k, l]) => { l.sort((a, b) => a - b); r[k] = l.length ? { casos: l.length, mediana: l[Math.floor(l.length / 2)], espnAntes: l.filter(x => x > 0).length, apiAntes: l.filter(x => x < 0).length } : null; });
  return { ...r, detalle: detalle.sort((a, b) => (a.e || a.a || 0) - (b.e || b.a || 0)) };
}
module.exports = { buscarIds, leerEspn, leerApiPartido, leerApiJugadores, anotar, valoresPartido, valoresJugadores, resumen };
