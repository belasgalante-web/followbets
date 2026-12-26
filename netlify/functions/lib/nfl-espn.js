// Traduce ESPN a la MISMA forma que devuelve la API paga de fútbol americano, para que el resto
// de la app no cambie. Sin red: se puede probar solo. Quien pide los datos es lib/nfl-fuente.js.

// ESPN -> id de equipo que ya usa la app (favoritos, historial y apuestas guardan este id).
const EQUIPOS = {
  22: [11, "Arizona Cardinals"], 1: [8, "Atlanta Falcons"], 33: [5, "Baltimore Ravens"], 2: [20, "Buffalo Bills"],
  29: [19, "Carolina Panthers"], 3: [16, "Chicago Bears"], 4: [10, "Cincinnati Bengals"], 5: [9, "Cleveland Browns"],
  6: [29, "Dallas Cowboys"], 7: [28, "Denver Broncos"], 8: [7, "Detroit Lions"], 9: [15, "Green Bay Packers"],
  34: [26, "Houston Texans"], 11: [21, "Indianapolis Colts"], 30: [2, "Jacksonville Jaguars"], 12: [17, "Kansas City Chiefs"],
  13: [1, "Las Vegas Raiders"], 24: [30, "Los Angeles Chargers"], 14: [31, "Los Angeles Rams"], 15: [25, "Miami Dolphins"],
  16: [32, "Minnesota Vikings"], 17: [3, "New England Patriots"], 18: [27, "New Orleans Saints"], 19: [4, "New York Giants"],
  20: [13, "New York Jets"], 21: [12, "Philadelphia Eagles"], 23: [22, "Pittsburgh Steelers"], 25: [14, "San Francisco 49ers"],
  26: [23, "Seattle Seahawks"], 27: [24, "Tampa Bay Buccaneers"], 10: [6, "Tennessee Titans"], 28: [18, "Washington Commanders"]
};
const ESPN_DE_EQUIPO = Object.fromEntries(Object.entries(EQUIPOS).map(([e, [a]]) => [a, Number(e)]));
const MEDIA = "https://media.api-sports.io/american-football";
// Escudos de ESPN (26/12/2026, Daniel: nada de americano depende de API-Sports). NFL va por la sigla de ESPN.
const SIGLA = { 22: "ari", 1: "atl", 33: "bal", 2: "buf", 29: "car", 3: "chi", 4: "cin", 5: "cle", 6: "dal", 7: "den", 8: "det", 9: "gb",
  34: "hou", 11: "ind", 30: "jax", 12: "kc", 13: "lv", 24: "lac", 14: "lar", 15: "mia", 16: "min", 17: "ne", 18: "no", 19: "nyg",
  20: "nyj", 21: "phi", 23: "pit", 25: "sf", 26: "sea", 27: "tb", 10: "ten", 28: "wsh" };
const logoNfl = idEspn => `https://a.espncdn.com/i/teamlogos/nfl/500/${SIGLA[idEspn]}.png`;
const logoNcaa = idEspn => `https://a.espncdn.com/i/teamlogos/ncaa/500/${idEspn}.png`;
const equipo = idEspn => { const x = EQUIPOS[idEspn]; return x ? { id: x[0], name: x[1], logo: logoNfl(idEspn) } : null; };
const LIGA = { id: 1, name: "NFL", logo: `${MEDIA}/leagues/1.png`, country: { name: "USA", code: "US", flag: "https://media.api-sports.io/flags/us.svg" } };

// Partidos y jugadores conservan el id de siempre cuando lo tienen (ids = {p:{espn:id}, j:{espn:id}}).
// Los nuevos usan el de ESPN: los partidos tal cual (>= 1e8) y los jugadores sumando 1e9.
const BASE_PARTIDO = 1e8, BASE_JUGADOR = 1e9;
// NCAA (ids.ncaa): mismos números de ESPN que NFL, así que los nuevos llevan otra base. Sus equipos salen
// de la tabla ids.e = {espn: [id, nombre, división, ids repetidos]}; uno fuera de la tabla usa 1e6 + el de ESPN.
const BASE_PARTIDO_NCAA = 1e9, BASE_JUGADOR_NCAA = 2e9, BASE_EQUIPO_NCAA = 1e6;
const idPartido = (espn, ids) => (ids.p || {})[espn] || Number(espn) + (ids.ncaa ? BASE_PARTIDO_NCAA : 0);
const idJugador = (espn, ids) => (ids.j || {})[espn] || (ids.ncaa ? BASE_JUGADOR_NCAA : BASE_JUGADOR) + Number(espn);
const fotoJugador = (idEspn, ids) => `https://a.espncdn.com/i/headshots/${ids && ids.ncaa ? "college-football" : "nfl"}/players/full/${idEspn}.png`;
// Foto a partir del id que usa la app. Los jugadores viejos (id de la API) necesitan la tabla inversa {idApp: idEspn};
// sin ella queda la imagen vieja (servidor de imágenes público, no usa la clave).
const fotoDeIdApp = (id, espnDeApp) => id >= BASE_JUGADOR_NCAA ? fotoJugador(id - BASE_JUGADOR_NCAA, { ncaa: true })
  : id >= BASE_JUGADOR ? fotoJugador(id - BASE_JUGADOR) : espnDeApp && espnDeApp[id] ? fotoJugador(espnDeApp[id]) : `${MEDIA}/players/${id}.png`;
const LIGA_NCAA = { ...LIGA, id: 2, name: "NCAA", logo: `${MEDIA}/leagues/2.png` };
function equipoDe(t, ids) {
  if (!t || !t.id) return null;
  if (!ids || !ids.ncaa) return equipo(t.id);
  const x = (ids.e || {})[t.id];
  if (x) return { id: x[0], name: x[1], logo: logoNcaa(t.id) };
  if (Number(t.id) <= 0) return null; // "por definirse"
  return { id: BASE_EQUIPO_NCAA + Number(t.id), name: t.location || t.displayName || "", logo: logoNcaa(t.id) };
}
const DIVISION = { FBS: "FBS (Division I-A)", FCS: "FCS (Division I-AA)" };

const num = v => (v === null || v === undefined || v === "" || isNaN(Number(v))) ? null : Number(v);
const CUARTOS = ["First", "Second", "Third", "Fourth"];

function estado(st, periodo, reloj) {
  const t = (st && st.type) || {}, q = periodo || (st && st.period) || 0, timer = reloj || (st && st.displayClock) || null;
  if (/POSTPONED/.test(t.name)) return { short: "PST", long: "Postponed", timer: null };
  if (/CANCELED|FORFEIT/.test(t.name)) return { short: "CANC", long: "Cancelled", timer: null };
  if (t.state === "pre" || !t.state) return { short: "NS", long: "Not Started", timer: null };
  if (t.state === "post") return q > 4 || /OT/.test(t.detail || "") ? { short: "AOT", long: "After Over Time", timer: null } : { short: "FT", long: "Finished", timer: null };
  if (t.name === "STATUS_HALFTIME") return { short: "HT", long: "Halftime", timer: null };
  return q > 4 ? { short: "OT", long: "Overtime", timer } : { short: `Q${q || 1}`, long: `${CUARTOS[(q || 1) - 1]} Quarter`, timer };
}

// Playoffs: ESPN numera 1 a 5 (el 4 es el Pro Bowl, que no entra porque no juegan equipos de la liga).
const RONDAS = { 1: "Wild Card", 2: "Divisional Round", 3: "Conference Championships", 5: "Super Bowl" };
const ETAPAS = { 1: "Pre Season", 2: "Regular Season", 3: "Post Season" };

// x: evento de scoreboard, o el header del summary (con season, week y competitions). null si no es NFL.
function partido(x, ids) {
  const c = x.competitions && x.competitions[0];
  if (!c) return null;
  const lado = l => (c.competitors || []).find(k => k.homeAway === l) || {};
  const H = lado("home"), A = lado("away"), eh = equipoDe(H.team || H, ids), ea = equipoDe(A.team || A, ids);
  if (!eh || !ea) return null;
  const st = estado(c.status || x.status), ts = Math.floor(Date.parse(c.date || x.date) / 1000), iso = new Date(ts * 1000).toISOString();
  const tipo = Number((x.season && x.season.type) || (x.seasonType && x.seasonType.type)) || 2, sem = Number(x.week && typeof x.week === "object" ? x.week.number : x.week) || null;
  const jugado = !["NS", "PST", "CANC"].includes(st.short);
  const marcador = t => {
    const l = (t.linescores || []).map(q => num(q.displayValue !== undefined ? q.displayValue : q.value)), ot = l.slice(4);
    const q = i => jugado && l[i] !== undefined ? l[i] : null;
    const s = t.score && typeof t.score === "object" ? t.score.displayValue : t.score;
    return { quarter_1: q(0), quarter_2: q(1), quarter_3: q(2), quarter_4: q(3), overtime: jugado && ot.length ? ot.reduce((a, b) => a + (b || 0), 0) : null, total: jugado ? num(s) : null };
  };
  const v = c.venue || {}, sh = marcador(H), sa = marcador(A);
  if (st.short === "FT" && (sh.overtime !== null || sa.overtime !== null)) { st.short = "AOT"; st.long = "After Over Time"; }
  return {
    game: { id: idPartido(x.id, ids), stage: ids.ncaa ? DIVISION[[H, A].some(t => ((ids.e || {})[(t.team || t).id] || [])[2] === "FBS") ? "FBS" : "FCS"] : ETAPAS[tipo] || "Regular Season", week: ids.ncaa ? (tipo === 3 ? "Bowls" : `Week ${sem}`) : tipo === 3 ? (RONDAS[sem] || `Week ${sem}`) : tipo === 1 ? (sem === 1 ? "Hall of Fame Weekend" : `Week ${sem - 1}`) : sem ? `Week ${sem}` : null,
      date: { timezone: "UTC", date: iso.slice(0, 10), time: iso.slice(11, 16), timestamp: ts },
      venue: { name: v.fullName || null, city: (v.address && v.address.city) || null }, status: st },
    league: { ...(ids.ncaa ? LIGA_NCAA : LIGA), season: String(x.season ? x.season.year : new Date(ts * 1000).getUTCFullYear()) },
    teams: { home: eh, away: ea }, scores: { home: sh, away: sa }
  };
}

// Jugadas de anotación. El jugador no trae id: la app lo saca del texto.
function eventos(s, ids = {}) {
  return (s.scoringPlays || []).map(p => {
    const q = (p.period && p.period.number) || 0, txt = String(p.text || "").trim();
    const m = txt.match(/^(.+?)\s+\d+\s*Yd/i);
    return { quarter: q > 4 ? "Overtime" : CUARTOS[q - 1] || null, minute: (p.clock && p.clock.displayValue) || null, team: equipoDe(p.team, ids),
      player: { id: null, name: m ? m[1] : null, image: null }, type: (p.scoringType && p.scoringType.abbreviation) || (p.type && p.type.abbreviation) || null,
      comment: txt, score: { home: num(p.homeScore), away: num(p.awayScore) } };
  }).filter(e => e.team);
}

// NCAA no trae los sacks por equipo (26/12: salían siempre en 0): se suman los de sus defensores.
function sacksDeJugadores(s, equipo) {
  const t = ((s.boxscore && s.boxscore.players) || []).find(x => String(x.team.id) === String(equipo.id));
  const g = t && (t.statistics || []).find(x => x.name === "defensive"), i = g ? g.keys.indexOf("sacks") : -1;
  return i < 0 ? 0 : g.athletes.reduce((a, x) => a + (parseFloat(x.stats[i]) || 0), 0);
}
function estadisticasEquipos(s, juego, ids) {
  const lista = ((s.boxscore && s.boxscore.teams) || []).filter(t => equipoDe(t.team, ids) && (t.statistics || []).length);
  if (lista.length < 2) return [];
  const leer = t => Object.fromEntries(t.statistics.map(x => [x.name, x.displayValue]));
  const valores = lista.map(leer);
  if (valores.every(v => v.totalYards === undefined)) return []; // antes de empezar trae promedios de temporada
  return lista.map((t, i) => {
    const v = valores[i], r = valores[1 - i], eq = equipoDe(t.team, ids), n = k => num(v[k]) || 0;
    const local = juego && juego.teams.home.id === eq.id;
    return { team: eq, statistics: {
      first_downs: { total: n("firstDowns"), passing: n("firstDownsPassing"), rushing: n("firstDownsRushing"), from_penalties: n("firstDownsPenalty"), third_down_efficiency: v.thirdDownEff || null, fourth_down_efficiency: v.fourthDownEff || null },
      plays: { total: n("totalOffensivePlays") }, yards: { total: n("totalYards"), yards_per_play: v.yardsPerPlay || null, total_drives: v.totalDrives || null },
      passing: { total: n("netPassingYards"), comp_att: v.completionAttempts || null, yards_per_pass: v.yardsPerPass || null, interceptions_thrown: n("interceptions"), sacks_yards_lost: v.sacksYardsLost || null },
      rushings: { total: n("rushingYards"), attempts: n("rushingAttempts"), yards_per_rush: v.yardsPerRushAttempt || null },
      red_zone: { made_att: v.redZoneAttempts || null }, penalties: { total: v.totalPenaltiesYards || null },
      turnovers: { total: n("turnovers"), lost_fumbles: n("fumblesLost"), interceptions: n("interceptions") }, posession: { total: v.possessionTime || null },
      interceptions: { total: num(r.interceptions) || 0 }, fumbles_recovered: { total: num(r.fumblesLost) || 0 }, sacks: { total: r.sacksYardsLost !== undefined ? parseInt(r.sacksYardsLost, 10) || 0 : sacksDeJugadores(s, t.team) },
      int_touchdowns: { total: n("defensiveTouchdowns") }, points_against: { total: juego ? juego.scores[local ? "away" : "home"].total : null }
    } };
  });
}

// grupo de ESPN -> [nombre de grupo, [[campo de siempre, clave de ESPN]...]]
const GRUPOS = {
  passing: ["Passing", [["comp att", "completions/passingAttempts"], ["yards", "passingYards"], ["average", "yardsPerPassAttempt"], ["passing touch downs", "passingTouchdowns"], ["interceptions", "interceptions"], ["sacks", "sacks-sackYardsLost"], ["rating", "adjQBR"]]],
  rushing: ["Rushing", [["total rushes", "rushingAttempts"], ["yards", "rushingYards"], ["average", "yardsPerRushAttempt"], ["rushing touch downs", "rushingTouchdowns"], ["longest rush", "longRushing"]]],
  receiving: ["Receiving", [["targets", "receivingTargets"], ["total receptions", "receptions"], ["yards", "receivingYards"], ["average", "yardsPerReception"], ["receiving touch downs", "receivingTouchdowns"], ["longest reception", "longReception"]]],
  fumbles: ["Fumbles", [["total", "fumbles"], ["lost", "fumblesLost"], ["rec", "fumblesRecovered"]]],
  defensive: ["Defensive", [["tackles", "totalTackles"], ["unassisted tackles", "soloTackles"], ["sacks", "sacks"], ["tfl", "tacklesForLoss"], ["passes defended", "passesDefended"], ["qb hts", "QBHits"], ["interceptions for touch downs", "defensiveTouchdowns"]]],
  interceptions: ["Interceptions", [["total interceptions", "interceptions"], ["yards", "interceptionYards"], ["intercepted touch downs", "interceptionTouchdowns"]]],
  kickReturns: ["Kick_returns", [["total", "kickReturns"], ["yards", "kickReturnYards"], ["average", "yardsPerKickReturn"], ["lg", "longKickReturn"], ["td", "kickReturnTouchdowns"]]],
  puntReturns: ["Punt_returns", [["total", "puntReturns"], ["yards", "puntReturnYards"], ["average", "yardsPerPuntReturn"], ["lg", "longPuntReturn"], ["td", "puntReturnTouchdowns"]]],
  kicking: ["Kicking", [["field goals", "fieldGoalsMade/fieldGoalAttempts"], ["pct", "fieldGoalPct"], ["long", "longFieldGoalMade"], ["extra point", "extraPointsMade/extraPointAttempts"], ["points", "totalKickingPoints"]]],
  punting: ["Punting", [["total", "punts"], ["yards", "puntYards"], ["average", "grossAvgPuntYards"], ["touchbacks", "touchbacks"], ["in20", "puntsInside20"], ["lg", "longPunt"]]]
};
// Fumbles forzados: la planilla no los trae, salen del relato: "J.Hurts FUMBLES (W.Anderson)". Si la
// jugada se corrigió por revisión vale solo lo que sigue a "REVERSED", y las anuladas no cuentan.
const inicialApellido = n => { const p = String(n).replace(/\b(Jr|Sr|II|III|IV|V)\b\.?/g, "").trim().split(/\s+/); return `${p[0][0]}.${p.slice(1).join("")}`.toLowerCase().replace(/[^a-z.]/g, ""); };
function fumblesForzados(s) {
  const d = s.drives || {}, cuenta = {}, vistas = new Set();
  [...(d.previous || []), ...(d.current ? [d.current] : [])].forEach(x => (x.plays || []).forEach(p => {
    if (vistas.has(p.id)) return; vistas.add(p.id);
    const txt = String(p.text || "").split(/REVERSED\.?/).pop();
    if (/No Play/i.test(txt)) return;
    for (const m of txt.matchAll(/FUMBLES \(([^)]+)\)/g)) { const k = m[1].toLowerCase().replace(/[^a-z.]/g, ""); if (k.length > 3) cuenta[k] = (cuenta[k] || 0) + 1; }
  }));
  return cuenta;
}
function estadisticasJugadores(s, ids) {
  const ff = fumblesForzados(s);
  return ((s.boxscore && s.boxscore.players) || []).filter(t => equipoDe(t.team, ids)).map(t => ({
    team: equipoDe(t.team, ids),
    groups: (t.statistics || []).filter(g => GRUPOS[g.name] && (g.athletes || []).length).map(g => {
      const [name, campos] = GRUPOS[g.name];
      return { name, players: g.athletes.map(a => {
        const id = idJugador(a.athlete.id, ids);
        return { player: { id, name: a.athlete.displayName, image: fotoJugador(a.athlete.id, ids) },
          statistics: [...campos.map(([n, k]) => { const i = g.keys.indexOf(k), v = i < 0 ? null : a.stats[i]; return { name: n, value: v === undefined || v === "--" || v === "" ? null : v }; }), ...(name === "Defensive" ? [{ name: "ff", value: String(ff[inicialApellido(a.athlete.displayName)] || 0) }] : [])] };
      }) };
    })
  })).filter(t => t.groups.length);
}

function posiciones(d, temporada, ids = {}) {
  const out = [];
  ((d && d.children) || []).forEach(conf => (conf.children && conf.children.length ? conf.children : [conf]).forEach(div => ((div.standings && div.standings.entries) || []).map(e => {
    const v = Object.fromEntries((e.stats || []).map(x => [x.type, x])), n = k => v[k] ? Number(v[k].value) || 0 : 0;
    // NCAA no trae derrotas sueltas: salen del récord ("11-3").
    const rec = v.total ? String(v.total.displayValue || v.total.summary || "").split("-").map(Number) : [];
    return { e, n, racha: v.streak && v.streak.displayValue, perdidos: v.losses ? n("losses") : rec[1] || 0, empates: v.ties ? n("ties") : rec[2] || 0 };
  }).sort((a, b) => ids.ncaa ? (a.n("playoffseed") || 99) - (b.n("playoffseed") || 99)
    : a.n("gamesbehind") - b.n("gamesbehind") || b.n("winpercent") - a.n("winpercent") || (a.n("playoffseed") || 99) - (b.n("playoffseed") || 99)).forEach(({ e, n, racha, perdidos, empates }, i) => {
    const team = equipoDe(e.team, ids);
    if (team) out.push({ league: { ...(ids.ncaa ? LIGA_NCAA : LIGA), season: Number(temporada) }, conference: ids.ncaa ? div.name.replace(/ Conference$/, "") : conf.name, division: ids.ncaa ? "Main" : div.name, position: i + 1, team, won: n("wins"), lost: perdidos, ties: empates,
      points: { for: n("pointsfor"), against: n("pointsagainst"), difference: n("pointsfor") - n("pointsagainst") }, streak: racha || null });
  })));
  return out;
}

const GRUPO_PLANTEL = { offense: "Offense", defense: "Defense", specialTeam: "Special Teams", injuredReserveOrOut: "Injured Reserve Or O", practiceSquad: "Practice Squad" };
function plantel(d, ids) {
  return ((d && d.athletes) || []).flatMap(g => (g.items || []).map(a => {
    const id = idJugador(a.id, ids);
    return { id, name: a.displayName, age: a.age || null, height: a.displayHeight || null, weight: a.displayWeight || null, college: (a.college && a.college.name) || null,
      group: GRUPO_PLANTEL[g.position] || null, position: (a.position && a.position.abbreviation) || null, number: num(a.jersey), salary: null,
      experience: a.experience && a.experience.years !== undefined ? a.experience.years : null, image: fotoJugador(a.id, ids) };
  }));
}

module.exports = { SIGLA, fotoDeIdApp, EQUIPOS, ESPN_DE_EQUIPO, BASE_PARTIDO, BASE_JUGADOR, BASE_PARTIDO_NCAA, BASE_JUGADOR_NCAA, BASE_EQUIPO_NCAA, equipoDe, equipo, partido, eventos, estadisticasEquipos, estadisticasJugadores, posiciones, plantel, fotoJugador };
