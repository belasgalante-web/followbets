// Traduce las respuestas de ESPN a la forma chica que usa la app. Sin red: se puede probar sola.

// Las dos ligas de básquet con ficha completa. Los ids de NCAA viajan y se guardan con 1.000.000.000
// sumado (BASE_NCAA): así no chocan con los de NBA y con el número alcanza para saber la liga.
const BASE_NCAA = 1000000000;
const LIGAS = {
  nba: { clave: "nba", base: 0, espn: "basketball/nba", periodos: 4, segundos: 720 },
  ncaa: { clave: "ncaa", base: BASE_NCAA, espn: "basketball/mens-college-basketball", periodos: 2, segundos: 1200 }
};
const ligaDe = id => Number(id) >= BASE_NCAA ? LIGAS.ncaa : LIGAS.nba;

const TZ = "America/Argentina/Buenos_Aires";
const diaArgentina = iso => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
const hoyArgentina = () => diaArgentina(Date.now());
function sumarDias(fecha, n) {
  const d = new Date(`${fecha}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const EN_JUEGO = ["Q1", "Q2", "Q3", "Q4", "OT", "HT"];
const enJuego = e => EN_JUEGO.includes(e);
const num = v => (v === null || v === undefined || v === "" || isNaN(Number(v))) ? null : Number(v);
const par = v => { const m = String(v || "").match(/^(\d+)-(\d+)$/); return m ? [Number(m[1]), Number(m[2])] : [null, null]; };

// Estado con los mismos códigos cortos que usan los otros deportes de la app.
// NCAA se juega en dos tiempos: el 1º viaja como Q1 y el 2º como Q3, así "1ª mitad" y "2ª mitad"
// de las apuestas valen igual que en NBA.
function leerEstado(st, periodo, reloj, L) {
  const t = (st && st.type) || {};
  if (/POSTPONED/.test(t.name)) return { estado: "PST", texto: "Postergado" };
  if (/CANCELED|FORFEIT/.test(t.name)) return { estado: "CANC", texto: "Cancelado" };
  if (t.state === "pre") return { estado: "NS", texto: null };
  if (t.state === "post") return { estado: "FT", texto: null };
  if (t.name === "STATUS_HALFTIME") return { estado: "HT", texto: "Entretiempo" };
  const q = periodo || 1;
  const N = L.periodos, extra = q - N;
  const nombre = extra <= 0 ? (N === 2 ? `${q}T` : `${q}º`) : (extra === 1 ? "OT" : `${extra}ºOT`);
  const fin = t.name === "STATUS_END_PERIOD" || reloj === "0.0" || reloj === "0:00";
  return { estado: extra > 0 ? "OT" : N === 2 ? (q === 1 ? "Q1" : "Q3") : `Q${q}`, texto: fin ? `Fin ${nombre}` : (reloj ? `${nombre} ${reloj}` : nombre) };
}

const logoOscuro = (t, L) => L.base ? `https://a.espncdn.com/i/teamlogos/ncaa/500-dark/${t.id}.png`
  : `https://a.espncdn.com/i/teamlogos/nba/500-dark/scoreboard/${String(t.abbreviation).toLowerCase()}.png`;
const LOGO_GENERICO = "https://a.espncdn.com/i/teamlogos/default-team-logo-500.png";
const ES_TORNEO = /^(NCAA )?Men's Basketball Championship/;

function armarPartido(id, fecha, comp, periodo, reloj, L) {
  const lado = l => (comp.competitors || []).find(c => c.homeAway === l);
  const h = lado("home"), a = lado("away");
  if (!h || !a || !h.team || !a.team) return null;
  const e = leerEstado(comp.status, periodo, reloj, L);
  const jugado = e.estado !== "NS";
  const equipo = c => {
    if (!(Number(c.team.id) > 0)) return { id: L.base, nombre: "A definir", corto: "A definir", abr: "", logo: LOGO_GENERICO, color: null };
    const x = {
      id: Number(c.team.id) + L.base, nombre: c.team.displayName, corto: c.team.shortDisplayName || c.team.location || c.team.name || c.team.displayName, abr: c.team.abbreviation || "",
      logo: logoOscuro(c.team, L), color: c.team.color || null
    };
    const rk = num(c.curatedRank ? c.curatedRank.current : c.rank);
    if (L.base && rk >= 1 && rk <= 25) x.rk = rk; // puesto en el ranking (top 25)
    return x;
  };
  const puntos = c => num(c.score && typeof c.score === "object" ? c.score.value : c.score);
  const cuartos = c => (c.linescores || []).map(x => num(x.value !== undefined ? x.value : x.displayValue));
  const nota = ((comp.notes || [])[0] || {}).headline || "";
  return {
    id: String(Number(id) + L.base), inicio: new Date(fecha).toISOString(), estado: e.estado, texto: e.texto,
    local: equipo(h), visitante: equipo(a),
    pl: jugado ? puntos(h) : null, pv: jugado ? puntos(a) : null,
    cuartosLocal: cuartos(h), cuartosVisitante: cuartos(a),
    ...(L.base && ES_TORNEO.test(nota) ? { torneo: true } : {})
  };
}

function partidoDeLista(e, L = LIGAS.nba) {
  const c = e && e.competitions && e.competitions[0];
  if (!c) return null;
  const st = c.status || e.status || {};
  return armarPartido(e.id, e.date, Object.assign({}, c, { status: st }), st.period, st.displayClock, L);
}

const segundosReloj = txt => { const m = String(txt || "").split(":"); return m.length === 2 ? Number(m[0]) * 60 + Number(m[1]) : Number(m[0]); };
const inicioPeriodo = (q, L) => q <= L.periodos ? (q - 1) * L.segundos : L.periodos * L.segundos + (q - L.periodos - 1) * 300;
const segundosJugados = (pl, L) => inicioPeriodo(pl.period.number, L) + (pl.period.number <= L.periodos ? L.segundos : 300) - segundosReloj(pl.clock.displayValue);

// Diferencia (visitante - local) minuto a minuto, más la mayor ventaja de cada uno.
function curvaDiferencia(jugadas, L) {
  const v = (jugadas || []).filter(x => x.period && x.clock && num(x.homeScore) !== null && num(x.awayScore) !== null)
    .map(x => ({ t: segundosJugados(x, L), d: x.awayScore - x.homeScore })).filter(x => x.t >= 0);
  if (v.length < 2) return null;
  const fin = Math.max(...v.map(x => x.t));
  const puntos = [];
  let i = 0, d = 0;
  for (let t = 0; t <= fin; t += 60) {
    while (i < v.length && v[i].t <= t) d = v[i++].d;
    puntos.push([t, d]);
  }
  if (fin % 60) puntos.push([fin, v[v.length - 1].d]);
  return { fin, puntos, maxLocal: Math.max(0, ...v.map(x => -x.d)), maxVisitante: Math.max(0, ...v.map(x => x.d)) };
}

function leerJugador(a, nombres, L) {
  const s = k => a.stats[nombres.indexOf(k)];
  const [tc, tci] = par(s("FG")), [t3, t3i] = par(s("3PT")), [tl, tli] = par(s("FT"));
  return {
    id: Number(a.athlete.id) + L.base, nombre: a.athlete.displayName, corto: a.athlete.shortName || a.athlete.displayName,
    foto: a.athlete.headshot ? a.athlete.headshot.href : null, titular: !!a.starter, enCancha: !!a.active,
    min: num(s("MIN")) || 0, pts: num(s("PTS")) || 0, reb: num(s("REB")) || 0, ast: num(s("AST")) || 0,
    rob: num(s("STL")) || 0, tap: num(s("BLK")) || 0, per: num(s("TO")) || 0, faltas: num(s("PF")) || 0,
    tc, tci, t3, t3i, tl, tli, ro: num(s("OREB")) || 0
  };
}

function leerEquipo(estadisticas) {
  const m = {};
  (estadisticas || []).forEach(x => { m[x.name] = x.displayValue; });
  const [tc, tci] = par(m["fieldGoalsMade-fieldGoalsAttempted"]), [t3, t3i] = par(m["threePointFieldGoalsMade-threePointFieldGoalsAttempted"]);
  const [tl, tli] = par(m["freeThrowsMade-freeThrowsAttempted"]);
  if (tci === null) return null;
  return {
    tc, tci, t3, t3i, tl, tli, reb: num(m.totalRebounds), ro: num(m.offensiveRebounds), ast: num(m.assists), rob: num(m.steals),
    tap: num(m.blocks), per: num(m.turnovers), faltas: num(m.fouls), pintura: num(m.pointsInPaint), contra: num(m.fastBreakPoints)
  };
}

// En vivo, ESPN actualiza el marcador unos segundos antes que los cuartos y las jugadas: el último
// cuarto y el último punto de la curva se ajustan para que siempre coincidan con el marcador.
function seguirMarcador(p, curva) {
  if (p.pl === null || p.pv === null) return;
  [[p.cuartosLocal, p.pl], [p.cuartosVisitante, p.pv]].forEach(([q, total]) => {
    if (!q.length) return;
    const ultimo = total - q.slice(0, -1).reduce((a, b) => a + (b || 0), 0);
    if (ultimo >= 0) q[q.length - 1] = ultimo;
  });
  if (!curva) return;
  const dif = p.pv - p.pl;
  curva.puntos[curva.puntos.length - 1][1] = dif;
  curva.maxLocal = Math.max(curva.maxLocal, -dif);
  curva.maxVisitante = Math.max(curva.maxVisitante, dif);
}

function partidoDeFicha(d, L = LIGAS.nba) {
  const c = d && d.header && d.header.competitions && d.header.competitions[0];
  if (!c) return null;
  const jugadas = d.plays || [], ultima = jugadas[jugadas.length - 1];
  const st = c.status || {};
  const partido = armarPartido(d.header.id, c.date, c,
    st.period || (ultima && ultima.period && ultima.period.number), st.displayClock || (ultima && ultima.clock && ultima.clock.displayValue), L);
  if (!partido) return null;
  const equipos = {}, jugadores = {};
  ((d.boxscore && d.boxscore.teams) || []).forEach(t => { equipos[Number(t.team.id) + L.base] = leerEquipo(t.statistics); });
  ((d.boxscore && d.boxscore.players) || []).forEach(t => {
    const g = t.statistics && t.statistics[0];
    if (!g) return;
    const nombres = g.names || g.labels || [];
    jugadores[Number(t.team.id) + L.base] = (g.athletes || []).filter(a => a.stats && a.stats.length).map(a => leerJugador(a, nombres, L));
  });
  const curva = partido.estado === "NS" ? null : curvaDiferencia(jugadas, L);
  if (enJuego(partido.estado)) seguirMarcador(partido, curva);
  return { partido, equipos, jugadores, curva };
}

const CONFERENCIAS = { East: "Conferencia Este", West: "Conferencia Oeste" };
function posiciones(d) {
  return (d.children || []).map(g => ({
    nombre: CONFERENCIAS[g.abbreviation] || g.name,
    equipos: ((g.standings && g.standings.entries) || []).map(e => {
      const v = n => { const x = (e.stats || []).find(s => s.name === n || s.type === n); return x || {}; };
      return {
        id: Number(e.team.id), nombre: e.team.displayName, corto: e.team.shortDisplayName, logo: logoOscuro(e.team, LIGAS.nba),
        pos: num(v("playoffSeed").value), g: num(v("wins").value), p: num(v("losses").value), pct: num(v("winPercent").value),
        dif: num(v("pointDifferential").value), ult10: v("lasttengames").displayValue || v("lasttengames").summary || null
      };
    }).sort((a, b) => (a.pos || 99) - (b.pos || 99))
  }));
}

// NCAA: la tabla de una conferencia y el ranking de los 25 mejores.
function tablaConferencia(d) {
  const L = LIGAS.ncaa;
  const equipos = ((d.standings && d.standings.entries) || []).map(e => {
    const por = {};
    (e.stats || []).forEach(x => { por[x.type] = x; });
    const v = t => por[t] || {};
    return {
      id: Number(e.team.id) + L.base, corto: e.team.shortDisplayName || e.team.displayName, logo: logoOscuro(e.team, L), rk: e.team.rank >= 1 && e.team.rank <= 25 ? e.team.rank : null,
      pos: num(v("playoffseed").value), conf: v("vsconf").summary || "0-0", total: v("total").summary || null, dif: num(v("pointdifferential").value), racha: v("streak").displayValue || null, pct: num(v("winpercent").value) || 0
    };
  });
  // Hasta que arrancan los partidos de conferencia (enero) el orden de ESPN no dice nada: va por el total.
  const empezo = equipos.some(e => e.conf !== "0-0");
  equipos.sort((a, b) => empezo ? (a.pos || 99) - (b.pos || 99) : b.pct - a.pct || (b.dif || 0) - (a.dif || 0));
  return equipos.length ? { nombre: d.shortName || d.name, equipos } : null;
}
function ranking(d) {
  const r = (d.rankings || []).find(x => /^ap$/i.test(x.type || "")) || (d.rankings || [])[0];
  if (!r) return null;
  const L = LIGAS.ncaa;
  const equipos = (r.ranks || []).filter(x => x.current <= 25 && x.team).map(x => ({
    id: Number(x.team.id) + L.base, corto: x.team.shortDisplayName || x.team.location || x.team.nickname || x.team.name, logo: logoOscuro(x.team, L),
    pos: x.current, antes: x.previous >= 1 && x.previous <= 25 ? x.previous : null, total: x.recordSummary || null
  }));
  return equipos.length ? { nombre: "Ranking · Top 25", ranking: true, equipos } : null;
}

module.exports = { LIGAS, ligaDe, tablaConferencia, ranking, hoyArgentina, sumarDias, diaArgentina, partidoDeLista, partidoDeFicha, posiciones, enJuego };
