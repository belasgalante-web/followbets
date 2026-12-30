// Básquet fuera de NBA/NCAA: traduce las respuestas de Euroliga/EuroCup (fuente oficial) y de
// API-Basketball a la misma forma que lib/nba-comun.js. Sin red: se puede probar sola.
//
// Ids (para saber la fuente con solo mirar el número; NBA va sin sumar y NCAA con 1.000.000.000):
//   API-Basketball  2.000.000.000 + id de partido o de equipo
//   Euroliga        3.000.000.000 + (partido: año*1000 + código · equipo: sigla en base 36)
//   EuroCup         3.100.000.000 + ídem

const BASE_API = 2000000000, BASE_EURO = 3000000000;
const COPAS = {
  E: { clave: "E", base: 3000000000, liga: { id: "euroliga", nombre: "Euroliga", pais: "Europe" } },
  U: { clave: "U", base: 3100000000, liga: { id: "eurocup", nombre: "EuroCup", pais: "Europe" } }
};
const copaDe = id => Number(id) >= COPAS.U.base ? COPAS.U : COPAS.E;
const idEquipo = (c, sigla) => c.base + parseInt(String(sigla).trim(), 36);
const siglaDe = id => (Number(id) - copaDe(id).base).toString(36).toUpperCase();
const idPartido = (c, anio, codigo) => c.base + anio * 1000 + Number(codigo);
const datosPartido = id => { const n = Number(id) - copaDe(id).base; return { copa: copaDe(id), anio: Math.floor(n / 1000), codigo: n % 1000 }; };

// Ligas que se toman de API-Basketball (id de la API → nombre). El país sale de la propia API.
const LIGAS_API = {
  281: "Mundial", 282: "AmeriCup", 197: "EuroBasket", 192: "Juegos Olímpicos", 280: "Copa Intercontinental",
  202: "Champions FIBA", 299: "Champions FIBA Américas", 201: "FIBA Europe Cup", 414: "Liga Sudamericana",
  117: "Liga ACB", 119: "Copa del Rey", 118: "Supercopa",
  18: "Liga Nacional", 22: "Super 20", 180: "Supercopa",
  104: "Süper Lig", 45: "Basket League", 52: "Lega A", 143: "Coppa Italia", 2: "LNB", 26: "NBB", 110: "Liga Uruguaya"
};
const EN_JUEGO = ["Q1", "Q2", "Q3", "Q4", "OT", "HT"];
const enJuego = e => EN_JUEGO.includes(e);
const num = v => (v === null || v === undefined || v === "" || isNaN(Number(v))) ? null : Number(v);
const suma = l => l.reduce((a, b) => a + (b || 0), 0);

// ---------- Euroliga / EuroCup ----------
// Una temporada entera viene en un pedido. Se guarda en corto: ese listado es calendario, resultados,
// historial y nombres a la vez.
function temporadaEuro(copa, anio, d) {
  const clubes = {};
  const club = x => {
    const c = x.club || {}, id = idEquipo(copa, c.code);
    clubes[id] = { nombre: c.name, corto: String(c.abbreviatedName || c.name).trim(), abr: c.tvCode || c.code, logo: (c.images && c.images.crest) || null };
    return id;
  };
  const cuartos = x => {
    const p = x.partials || {}, total = num(x.score) || 0;
    let q = [p.partials1, p.partials2, p.partials3, p.partials4].map(v => num(v) || 0);
    if (suma(q) > total && q[3] <= total) q = q.map((v, i) => i ? v - q[i - 1] : v); // por si vienen acumulados
    const extra = total - suma(q);
    return extra > 0 ? q.concat(extra) : q;
  };
  const juegos = (d.data || []).filter(g => g.local && g.road && g.local.club && g.road.club && !g.local.club.isVirtual && !g.road.club.isVirtual && g.utcDate).map(g => {
    const j = { id: idPartido(copa, anio, g.gameCode), ini: new Date(g.utcDate).toISOString(), r: num(g.round), f: (g.phaseType || {}).code || null, l: club(g.local), v: club(g.road) };
    if (g.played) Object.assign(j, { pl: num(g.local.score), pv: num(g.road.score), ql: cuartos(g.local), qv: cuartos(g.road) });
    return j;
  }).sort((a, b) => a.ini.localeCompare(b.ini));
  return { juegos, clubes };
}
const equipoEuro = (id, clubes) => ({ id, ...(clubes[id] || { nombre: "", corto: "", abr: "", logo: null }), color: null });
function partidoEuro(j, clubes) {
  const fin = j.pl !== undefined;
  return {
    id: String(j.id), inicio: j.ini, estado: fin ? "FT" : "NS", texto: null, liga: copaDe(j.id).liga, ronda: j.r,
    local: equipoEuro(j.l, clubes), visitante: equipoEuro(j.v, clubes),
    pl: fin ? j.pl : null, pv: fin ? j.pv : null, cuartosLocal: fin ? j.ql : [], cuartosVisitante: fin ? j.qv : []
  };
}
// Marcador en vivo (live.euroleague.net/api/Header). Los puntos por cuarto vienen acumulados.
function aplicarVivoEuro(p, h) {
  if (!h || p.estado === "FT") return p;
  const jugado = String(h.GameTime || "").match(/^(\d+):(\d+)/), min = jugado ? Number(jugado[1]) + Number(jugado[2]) / 60 : 0;
  const pl = num(h.ScoreA), pv = num(h.ScoreB);
  if (!h.Live && !min) return p;
  const resta = String(h.RemainingPartialTime || "").replace(/^0(\d:)/, "$1"), cerrado = !resta || /^0?0:00$/.test(resta);
  const porReloj = min < 40 ? Math.floor((min - (cerrado && min ? 0.01 : 0)) / 10) + 1 : (min === 40 && (cerrado || pl !== pv)) ? 4 : 4 + Math.ceil((min - 40) / 5 || 1);
  const q = parseInt(h.Quarter, 10) > 0 ? parseInt(h.Quarter, 10) : porReloj;
  const cuartos = l => {
    const ac = [1, 2, 3, 4].map(i => num(h[`ScoreQuarter${i}${l}`]) || 0), total = l === "A" ? pl : pv, out = [];
    for (let i = 0; i < Math.min(q, 4); i++) out.push((i === q - 1 ? total : ac[i]) - (i ? ac[i - 1] : 0));
    if (q > 4) out.push(total - ac[3]);
    return out.map(v => Math.max(0, v));
  };
  const terminado = !h.Live && min >= 40 && pl !== pv;
  const extra = q - 4, nombre = extra <= 0 ? `${q}º` : extra === 1 ? "OT" : `${extra}ºOT`;
  Object.assign(p, { pl, pv, cuartosLocal: cuartos("A"), cuartosVisitante: cuartos("B") });
  if (terminado) return Object.assign(p, { estado: "FT", texto: null });
  if (q === 2 && cerrado) return Object.assign(p, { estado: "HT", texto: "Entretiempo" });
  return Object.assign(p, { estado: extra > 0 ? "OT" : `Q${q}`, texto: !min ? "1º 10:00" : cerrado ? `Fin ${nombre}` : `${nombre} ${resta}` }); // sin tiempo jugado = recién por largar
}
function estadisticasEuro(b) {
  const t = ((b && b.Stats) || []).map(x => x.totr);
  if (t.length !== 2 || !t[0] || !t[1] || !(t[0].FieldGoalsAttempted2 + t[1].FieldGoalsAttempted2 > 0)) return null;
  return t.map(x => ({
    tc: x.FieldGoalsMade2 + x.FieldGoalsMade3, tci: x.FieldGoalsAttempted2 + x.FieldGoalsAttempted3, t3: x.FieldGoalsMade3, t3i: x.FieldGoalsAttempted3,
    tl: x.FreeThrowsMade, tli: x.FreeThrowsAttempted, reb: x.TotalRebounds, ro: x.OffensiveRebounds, ast: x.Assistances, rob: x.Steals,
    tap: x.BlocksFavour, per: x.Turnovers, faltas: x.FoulsCommited, pintura: null, contra: null
  }));
}
function tablaEuro(copa, d) {
  const grupos = new Map();
  (d.teams || []).forEach(t => {
    const g = t.groupName || "";
    if (!grupos.has(g)) grupos.set(g, []);
    grupos.get(g).push({ id: idEquipo(copa, t.club.code), corto: String(t.club.abbreviatedName || t.club.name).trim(), logo: (t.club.images && t.club.images.crest) || null,
      pos: num(t.position), g: num(t.gamesWon), p: num(t.gamesLost), pct: parseFloat(t.winPercentage) / 100 || 0, dif: num(String(t.pointsDifference).replace("+", "")), ult10: t.lastTenRecord || null });
  });
  return [...grupos].sort(([a], [b]) => a.localeCompare(b)).map(([g, equipos]) => ({ nombre: grupos.size > 1 && g ? `${copa.liga.nombre} · Grupo ${g.replace(/^Group /i, "")}` : copa.liga.nombre, equipos: equipos.sort((a, b) => (a.pos || 99) - (b.pos || 99)) }));
}

// ---------- API-Basketball ----------
function partidoApi(g) {
  const nombre = LIGAS_API[g.league.id];
  if (!nombre) return null;
  const q = s => [s.quarter_1, s.quarter_2, s.quarter_3, s.quarter_4, s.over_time].filter(v => v !== null && v !== undefined).map(Number);
  const ql = q(g.scores.home), qv = q(g.scores.away), n = Math.max(ql.length, qv.length);
  const st = g.status.short, timer = g.status.timer;
  let estado = "NS", texto = null;
  if (["FT", "AOT", "AWD"].includes(st)) estado = "FT";
  else if (["POST", "SUSP"].includes(st)) [estado, texto] = ["PST", "Postergado"];
  else if (["CANC", "ABD"].includes(st)) [estado, texto] = ["CANC", "Cancelado"];
  else if (st === "HT") [estado, texto] = ["HT", "Entretiempo"];
  else if (/^Q[1-4]$/.test(st)) [estado, texto] = [st, `${st[1]}º${timer ? ` min ${timer}` : ""}`];
  else if (st === "OT") [estado, texto] = ["OT", "OT"];
  else if (st === "BT") [estado, texto] = n >= 4 ? ["Q4", "Fin 4º"] : [`Q${Math.max(1, n)}`, `Fin ${Math.max(1, n)}º`];
  const eq = t => ({ id: BASE_API + t.id, nombre: t.name, corto: t.name, abr: t.name.slice(0, 3).toUpperCase(), logo: t.logo, color: null });
  const jugado = estado !== "NS" && estado !== "PST" && estado !== "CANC";
  return {
    id: String(BASE_API + g.id), inicio: new Date(g.date).toISOString(), estado, texto,
    liga: { id: `api-${g.league.id}`, nombre, pais: g.country.name, flag: /flags\/\w+\.svg$/.test(g.country.flag || "") ? g.country.flag : null, logo: null },
    local: eq(g.teams.home), visitante: eq(g.teams.away), pl: jugado ? num(g.scores.home.total) : null, pv: jugado ? num(g.scores.away.total) : null,
    cuartosLocal: jugado ? ql : [], cuartosVisitante: jugado ? qv : []
  };
}
function estadisticasApi(r) {
  const out = {};
  (r || []).forEach(t => {
    if (!t.field_goals || !(t.field_goals.attempts > 0)) return;
    // La API manda los libres convertidos e intentados al revés.
    const l = [num(t.freethrows_goals.total) || 0, num(t.freethrows_goals.attempts) || 0].sort((a, b) => a - b);
    // Y en "field_goals" solo cuenta los dobles: acá, como en NBA, los tiros de campo incluyen los triples.
    out[BASE_API + t.team.id] = { tc: t.field_goals.total + t.threepoint_goals.total, tci: t.field_goals.attempts + t.threepoint_goals.attempts, t3: t.threepoint_goals.total, t3i: t.threepoint_goals.attempts, tl: l[0], tli: l[1],
      reb: num(t.rebounds.total), ro: num(t.rebounds.offence), ast: num(t.assists), rob: num(t.steals), tap: num(t.blocks), per: num(t.turnovers), faltas: num(t.personal_fouls), pintura: null, contra: null };
  });
  return out;
}

// ---------- Forma del historial (la misma que devuelve la base para NBA) ----------
const paraHistorial = p => ({ id: Number(p.id), inicio: p.inicio, tipo: null, liga: p.liga, local: p.local.id, visitante: p.visitante.id,
  ...(p.estado === "FT" ? { pl: p.pl, pv: p.pv, periodos: Math.max(p.cuartosLocal.length, p.cuartosVisitante.length) || null, est: null } : {}) });
function conNombres(respuesta, partidos) {
  const equipos = {};
  partidos.forEach(p => [p.local, p.visitante].forEach(e => { equipos[e.id] = { nombre: e.nombre, corto: Number(e.id) < BASE_EURO ? nombreClub(e.corto) : e.corto, abr: e.abr, logo: e.logo }; }));
  return { ...respuesta, equipos };
}

// Nombres de la Liga Nacional como se escriben acá (la API los manda sin acentos y a veces largos).
const NOMBRES_CLUB = { "Instituto de Cordoba": "Instituto", "La Union": "La Unión", "Olimpico": "Olímpico", "Penarol": "Peñarol", "Obera TC": "Oberá", "Lanus": "Lanús", "Independiente de Oliva": "Ind. de Oliva",
  "Racing de Chivilcoy": "Racing (Ch)", "San Martin": "San Martín", "Union De Santa Fe": "Unión (SF)", "Zarate": "Zárate", "Obras Sanitarias": "Obras" };
const nombreClub = n => NOMBRES_CLUB[n] || n;
// Un partido de API-Basketball con esos nombres; los de Euroliga y EuroCup quedan igual.
const conNombreLocal = p => Number(p.id) >= BASE_EURO ? p : { ...p, local: { ...p.local, corto: nombreClub(p.local.corto) }, visitante: { ...p.visitante, corto: nombreClub(p.visitante.corto) } };

module.exports = { nombreClub, conNombreLocal, BASE_API, BASE_EURO, COPAS, LIGAS_API, copaDe, siglaDe, datosPartido, enJuego, temporadaEuro, partidoEuro, aplicarVivoEuro, estadisticasEuro, tablaEuro, partidoApi, estadisticasApi, paraHistorial, conNombres };
