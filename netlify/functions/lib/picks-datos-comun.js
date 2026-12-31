// Datos de los partidos de los picks de tipsters, guardados en el servidor (26/12/2026, pedido de Daniel):
// todos los usuarios ven lo mismo y la API no se consulta una vez por usuario. Store "picks-datos":
//   fut:{id}  → lo que devuelve stats-multi para ese partido (recortado: lo que usa la app para resolver)
//   am:{id}   → {game, players} de fútbol americano (ESPN)
//   nba:{id}  → la ficha de nba?action=partido (NBA y NCAA de básquet, ESPN)
//   indice    → {clave: {t, final}} para saber qué falta sin leer cada partido
// Cada valor es {t, final, d}. Un partido terminado se sigue pidiendo 10 minutos más (CIERRE_MS) y después ya no.
// Lo usan picks-datos.js (la app lee) y picks-datos-vivo.js (cada 2 minutos actualiza lo que está en juego).
const { getStore } = require("@netlify/blobs");

// DEPLOY_URL: en la versión de prueba pide a su propio football.js (con URL pediría al de producción).
const BASE = () => process.env.DEPLOY_URL || process.env.URL || "https://followbets.netlify.app";
// Jugadores de fútbol desde ESPN (31/12/2026): los partidos de fútbol se guardan con la clave "fute:" (players de ESPN,
// ids 3e9 + id de ESPN). Los "fut:" viejos (players de la API) quedan sin uso.
const FUT = "fute";
const FINAL_FUT = ["FT", "AET", "PEN", "AWD", "WO", "CANC", "ABD"];
const FINAL_AM = ["FT", "AOT", "CANC"];
const FINAL_NBA = ["FT", "CANC"];
const store = () => getStore("picks-datos");

async function pedirJson(ruta) {
  const r = await fetch(`${BASE()}/.netlify/functions/${ruta}`, { headers: { "User-Agent": "followbets-picks-datos" } });
  if (!r.ok) throw new Error(`${ruta.split("?")[0]} respondió ${r.status}`);
  return r.json();
}

// Recorta un partido de stats-multi a lo que usa la app (evaluarLegPick, statJugadorFutbol, regla de
// sustitución): sin esto cada partido pesa ~60 KB.
function recortarFutbol(res) {
  const it = res.fixture || {};
  const players = (res.players || []).map(g => ({
    team: g.team, cambios: g.cambios,
    players: (g.players || []).map(j => {
      const s = (j.statistics || [])[0] || {};
      return { player: { id: j.player.id, name: j.player.name }, statistics: [{
        games: { minutes: s.games && s.games.minutes, position: s.games && s.games.position, substitute: s.games && s.games.substitute },
        goals: s.goals, shots: s.shots, fouls: s.fouls, cards: s.cards, passes: s.passes, tackles: s.tackles }] };
    })
  }));
  const events = (it.events || []).filter(e => ["subst", "Goal", "Card"].includes(e.type));
  return {
    statistics: res.statistics || [], players,
    fixture: { fixture: it.fixture, league: it.league && { id: it.league.id, name: it.league.name }, teams: it.teams, goals: it.goals, score: it.score, events },
    statistics1h: res.statistics1h, statistics2h: res.statistics2h
  };
}

// claves: ["fut:123", "am:456", "nba:basquet-789"]. Devuelve {clave: {t, final, d}} con lo que se pudo pedir.
// mitades: ids de fútbol que también necesitan estadísticas por tiempo (picks de 1er o 2do tiempo, 28/12/2026).
// stats-multi las trae con &half= (un pedido extra por partido, hasta 10 por llamada).
async function pedirClaves(claves, fechasAm, mitades) {
  const out = {};
  const conMitad = new Set((mitades || []).map(String));
  // "fute:" = jugadores de ESPN (&jug=espn); "fut:" = como antes, jugadores de la API (picks de jugador viejos, con id de la API).
  for (const pref of [FUT, "fut"]) {
  const fut = claves.filter(c => c.startsWith(`${pref}:`)).map(c => c.slice(pref.length + 1));
  for (let i = 0; i < fut.length; i += 10) {
    const lote = fut.slice(i, i + 10);
    try {
      const half = lote.filter(id => conMitad.has(String(id)));
      const d = await pedirJson(`football?action=stats-multi${pref === FUT ? "&jug=espn" : ""}&fixtures=${lote.join("-")}${half.length ? `&half=${half.join("-")}` : ""}`);
      lote.forEach(id => {
        const r = (d.resultados || {})[id];
        if (!r) return;
        const est = r.fixture && r.fixture.fixture && r.fixture.fixture.status && r.fixture.fixture.status.short;
        out[`${pref}:${id}`] = { t: Date.now(), final: FINAL_FUT.includes(est), mit: conMitad.has(String(id)), d: recortarFutbol(r) };
      });
    } catch (e) { /* se reintenta en la próxima vuelta */ }
  }
  }

  const am = claves.filter(c => c.startsWith("am:")).map(c => c.slice(3));
  if (am.length) {
    const juegos = {};
    const fechas = [...new Set(am.map(id => (fechasAm || {})[id]).filter(Boolean))];
    await Promise.all(fechas.map(async f => {
      try { (await pedirJson(`football?action=fixtures-dia-americano&date=${f}`)).response.forEach(g => { if (g.game) juegos[g.game.id] = g; }); } catch (e) {}
    }));
    await Promise.all(am.map(async id => {
      const g = juegos[id];
      if (!g) return;
      let players = null;
      if (g.game.status.short !== "NS") {
        try { const d = await pedirJson(`football?action=match-detail-americano&id=${id}&parts=players`); if (!(d.erroresAPI && d.erroresAPI.length)) players = d.players || []; } catch (e) {}
      }
      out[`am:${id}`] = { t: Date.now(), final: FINAL_AM.includes(g.game.status.short) && players !== null, d: { game: g, players } };
    }));
  }
  const nba = claves.filter(c => c.startsWith("nba:")).map(c => c.slice(4));
  await Promise.all(nba.map(async id => {
    try {
      const n = String(id).replace(/^basquet-/, ""), funcion = Number(n) >= 2e9 && Number(n) < 4e9 ? "basquet-ligas" : "nba"; // Euroliga, EuroCup y Liga Nacional
      const d = await pedirJson(`${funcion}?action=partido&id=${n}`);
      out[`nba:${id}`] = { t: Date.now(), final: FINAL_NBA.includes(d.partido && d.partido.estado), d };
    } catch (e) {}
  }));
  return out;
}

const CIERRE_MS = 10 * 60000;
// Terminado hace 10 minutos o más: ya no se pide. Los guardados antes de esta regla (sin fin) cuentan como cerrados.
function cerrado(x, ahora) { return !!(x && x.final && (!x.fin || ahora - x.fin >= CIERRE_MS)); }

async function guardar(st, nuevos) {
  const claves = Object.keys(nuevos);
  if (!claves.length) return;
  await Promise.all(claves.map(k => st.setJSON(k, nuevos[k])));
  const indice = (await st.get("indice", { type: "json" }).catch(() => null)) || {};
  // fin = primera vez que se lo vio terminado. Se sigue pidiendo 10 minutos más (pedido de Daniel, 26/12/2026):
  // remates, offsides o tarjetas del final a veces la API los publica unos minutos después.
  claves.forEach(k => {
    const prev = indice[k] || {};
    const fin = nuevos[k].final ? (prev.fin || nuevos[k].t) : null;
    indice[k] = { t: nuevos[k].t, final: nuevos[k].final, fin, mit: !!(nuevos[k].mit || (prev.mit && !nuevos[k].final)) };
  });
  await st.setJSON("indice", indice);
}

// Clave de cada selección de un pick (null si no necesita datos: manual, futuro o sin partido).
function claveLeg(l) {
  if (!l || !l.fixtureId || l.categoria === "manual" || l.categoria === "futuro") return null;
  if (String(l.fixtureId).startsWith("basquet-")) return `nba:${l.fixtureId}`;
  if (l.deporte === "americano") return `am:${l.fixtureId}`;
  // Pick de jugador cargado con el id de la API (antes del cambio a ESPN): se resuelve con los datos de la API.
  if (l.categoria === "jugador" && l.jugadorId && Number(l.jugadorId) < 3e9) return `fut:${l.fixtureId}`;
  return `${FUT}:${l.fixtureId}`;
}
// Selección de fútbol de 1er o 2do tiempo que se resuelve con estadísticas por tiempo (corners, tiros, tarjetas…).
// Los goles por tiempo salen del marcador del entretiempo y no la necesitan (igual que usaStatsPorTiempo de la app).
function legNecesitaMitad(l) {
  return !!l && (l.periodo === "1T" || l.periodo === "2T") && l.tipo && l.tipo !== "Goals"
    && (!l.categoria || l.categoria === "linea") && !String(l.fixtureId).startsWith("basquet-") && l.deporte !== "americano";
}
const fechaBA = iso => new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });

module.exports = { store, pedirClaves, guardar, claveLeg, fechaBA, cerrado, legNecesitaMitad };
