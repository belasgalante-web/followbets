// Traduce las respuestas de ESPN a la forma chica que usa la app. Sin red: se puede probar sola.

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
function leerEstado(st, periodo, reloj) {
  const t = (st && st.type) || {};
  if (/POSTPONED/.test(t.name)) return { estado: "PST", texto: "Postergado" };
  if (/CANCELED|FORFEIT/.test(t.name)) return { estado: "CANC", texto: "Cancelado" };
  if (t.state === "pre") return { estado: "NS", texto: null };
  if (t.state === "post") return { estado: "FT", texto: null };
  if (t.name === "STATUS_HALFTIME") return { estado: "HT", texto: "Entretiempo" };
  const q = periodo || 1;
  const nombre = q <= 4 ? `${q}º` : (q === 5 ? "OT" : `${q - 4}ºOT`);
  const fin = t.name === "STATUS_END_PERIOD" || reloj === "0.0" || reloj === "0:00";
  return { estado: q <= 4 ? `Q${q}` : "OT", texto: fin ? `Fin ${nombre}` : (reloj ? `${nombre} ${reloj}` : nombre) };
}

const logoOscuro = abr => `https://a.espncdn.com/i/teamlogos/nba/500-dark/scoreboard/${String(abr).toLowerCase()}.png`;

function armarPartido(id, fecha, comp, periodo, reloj) {
  const lado = l => (comp.competitors || []).find(c => c.homeAway === l);
  const h = lado("home"), a = lado("away");
  if (!h || !a || !h.team || !a.team) return null;
  const e = leerEstado(comp.status, periodo, reloj);
  const jugado = e.estado !== "NS";
  const equipo = c => ({
    id: Number(c.team.id), nombre: c.team.displayName, corto: c.team.shortDisplayName || c.team.name, abr: c.team.abbreviation,
    logo: logoOscuro(c.team.abbreviation), color: c.team.color || null
  });
  const cuartos = c => (c.linescores || []).map(x => num(x.value !== undefined ? x.value : x.displayValue));
  return {
    id: String(id), inicio: new Date(fecha).toISOString(), estado: e.estado, texto: e.texto,
    local: equipo(h), visitante: equipo(a),
    pl: jugado ? num(h.score) : null, pv: jugado ? num(a.score) : null,
    cuartosLocal: cuartos(h), cuartosVisitante: cuartos(a)
  };
}

function partidoDeLista(e) {
  const c = e && e.competitions && e.competitions[0];
  if (!c) return null;
  const st = c.status || e.status || {};
  return armarPartido(e.id, e.date, Object.assign({}, c, { status: st }), st.period, st.displayClock);
}

const segundosReloj = txt => { const m = String(txt || "").split(":"); return m.length === 2 ? Number(m[0]) * 60 + Number(m[1]) : Number(m[0]); };
const inicioPeriodo = q => q <= 4 ? (q - 1) * 720 : 2880 + (q - 5) * 300;
const segundosJugados = pl => inicioPeriodo(pl.period.number) + (pl.period.number <= 4 ? 720 : 300) - segundosReloj(pl.clock.displayValue);

// Diferencia (visitante - local) minuto a minuto, más la mayor ventaja de cada uno.
function curvaDiferencia(jugadas) {
  const v = (jugadas || []).filter(x => x.period && x.clock && num(x.homeScore) !== null && num(x.awayScore) !== null)
    .map(x => ({ t: segundosJugados(x), d: x.awayScore - x.homeScore })).filter(x => x.t >= 0);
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

function leerJugador(a, nombres) {
  const s = k => a.stats[nombres.indexOf(k)];
  const [tc, tci] = par(s("FG")), [t3, t3i] = par(s("3PT")), [tl, tli] = par(s("FT"));
  return {
    id: Number(a.athlete.id), nombre: a.athlete.displayName, corto: a.athlete.shortName || a.athlete.displayName,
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

function partidoDeFicha(d) {
  const c = d && d.header && d.header.competitions && d.header.competitions[0];
  if (!c) return null;
  const jugadas = d.plays || [], ultima = jugadas[jugadas.length - 1];
  const st = c.status || {};
  const partido = armarPartido(d.header.id, c.date, c,
    st.period || (ultima && ultima.period && ultima.period.number), st.displayClock || (ultima && ultima.clock && ultima.clock.displayValue));
  if (!partido) return null;
  const equipos = {}, jugadores = {};
  ((d.boxscore && d.boxscore.teams) || []).forEach(t => { equipos[t.team.id] = leerEquipo(t.statistics); });
  ((d.boxscore && d.boxscore.players) || []).forEach(t => {
    const g = t.statistics && t.statistics[0];
    if (!g) return;
    const nombres = g.names || g.labels || [];
    jugadores[t.team.id] = (g.athletes || []).filter(a => a.stats && a.stats.length).map(a => leerJugador(a, nombres));
  });
  const curva = partido.estado === "NS" ? null : curvaDiferencia(jugadas);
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
        id: Number(e.team.id), nombre: e.team.displayName, corto: e.team.shortDisplayName, logo: logoOscuro(e.team.abbreviation),
        pos: num(v("playoffSeed").value), g: num(v("wins").value), p: num(v("losses").value), pct: num(v("winPercent").value),
        dif: num(v("pointDifferential").value), ult10: v("lasttengames").displayValue || v("lasttengames").summary || null
      };
    }).sort((a, b) => (a.pos || 99) - (b.pos || 99))
  }));
}

module.exports = { hoyArgentina, sumarDias, diaArgentina, partidoDeLista, partidoDeFicha, posiciones, enJuego };
