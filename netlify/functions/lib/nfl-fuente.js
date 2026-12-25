// Única puerta de entrada a los datos de fútbol americano. Recibe la misma ruta de siempre
// ("/games?id=…", "/games/statistics/players?id=…") y devuelve {response, errors} con la misma forma:
// NFL sale de ESPN (gratis) y NCAA de la API paga (API-Sports).
//
// Para volver a la API paga en NFL: FUENTE_NFL = "api". El código anterior queda entero.
const { getStore } = require("@netlify/blobs");
const T = require("./nfl-espn");

const FUENTE_NFL = "espn"; // "espn" | "api"
const API = "https://v1.american-football.api-sports.io";
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/football/nfl";
const POSICIONES = "https://site.api.espn.com/apis/v2/sports/football/nfl/standings";
const TZ = "America/Argentina/Buenos_Aires";
const almacen = () => getStore("nfl-espn");

async function pedirApi(ruta, headers) { return (await fetch(API + ruta, { headers })).json(); }

// Memoria de la función: juntas las pestañas de una ficha comparten un solo pedido a ESPN.
const memoria = new Map();
function conMemoria(clave, seg, fn) {
  const m = memoria.get(clave);
  if (m && Date.now() - m.t < seg * 1000) return m.p;
  if (memoria.size > 60) memoria.clear();
  const p = fn();
  memoria.set(clave, { t: Date.now(), p });
  p.catch(() => memoria.delete(clave));
  return p;
}
async function pedirEspn(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(9000) });
  if (!r.ok) throw new Error(`ESPN ${r.status}`);
  return r.json();
}

// {p:{espn:id}, j:{espn:id}}: lo arma nfl-ids-armar. Sin esto no se responde: los ids cambiarían.
function leerIds() {
  return conMemoria("ids", 600, async () => {
    const [p, j] = await Promise.all([almacen().get("ids-partidos", { type: "json" }), almacen().get("ids-jugadores", { type: "json" })]);
    if (!p || !j) throw new Error("faltan los ids de NFL (nfl-ids-armar)");
    return { p, j, deApi: Object.fromEntries(Object.entries(p).map(([e, a]) => [a, e])) };
  });
}

const temporadaVigente = () => { const d = new Date(); return d.getUTCMonth() >= 7 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; };
const tablero = params => pedirEspn(`${ESPN}/scoreboard?limit=1000&${params}`).then(d => d.events || []);
const soloFinal = g => ["FT", "AOT", "CANC"].includes(g.game.status.short);

// Calendario completo de una temporada, semana por semana (ESPN no acepta rangos de fechas). Guardado
// 6 horas; las semanas con todo terminado no se vuelven a pedir.
const SEMANAS = [[1, 4], [2, 18], [3, 5]].flatMap(([tipo, n]) => Array.from({ length: n }, (_, i) => `${tipo}-${i + 1}`)).filter(s => s !== "3-4"); // 3-4: Pro Bowl
const pedirSemana = (temporada, s) => { const [tipo, n] = s.split("-"); return tablero(`dates=${temporada}&seasontype=${tipo}&week=${n}`); };
function calendario(temporada, ids) {
  return conMemoria(`cal:${temporada}`, 600, async () => {
    const store = almacen(), clave = `cal3:${temporada}`;
    const g = (await store.get(clave, { type: "json" }).catch(() => null)) || { t: 0, semanas: {} };
    const lista = () => Object.values(g.semanas).flat();
    const faltan = SEMANAS.filter(s => !(g.semanas[s] || []).length || !g.semanas[s].every(soloFinal));
    if (!faltan.length || Date.now() - g.t < 6 * 3600000) return lista();
    const r = await Promise.all(faltan.map(s => pedirSemana(temporada, s).catch(() => null)));
    faltan.forEach((s, i) => { if (r[i]) g.semanas[s] = r[i].map(e => T.partido(e, ids)).filter(x => x && Number(x.league.season) === temporada); });
    if (!lista().length) throw new Error("calendario vacío");
    if (r.every(Boolean)) { g.t = Date.now(); await store.setJSON(clave, g).catch(() => {}); }
    return lista();
  });
}
// El calendario con la semana en curso al minuto encima.
async function partidosTemporada(temporada, ids) {
  const base = await calendario(temporada, ids);
  if (temporada !== temporadaVigente()) return base;
  const semana = await conMemoria("semana", 15, () => tablero("")).catch(() => []);
  const m = new Map(base.map(g => [g.game.id, g]));
  semana.map(e => T.partido(e, ids)).filter(g => g && Number(g.league.season) === temporada).forEach(g => m.set(g.game.id, g));
  return [...m.values()];
}
const resumen = espn => conMemoria(`s:${espn}`, 6, () => pedirEspn(`${ESPN}/summary?event=${espn}`));

async function partidoPorId(espn, ids) {
  const s = await resumen(espn), h = s.header || {};
  const g = T.partido({ ...h, id: espn, season: h.season, week: h.week }, ids);
  if (g) { const v = s.gameInfo && s.gameInfo.venue; if (v) g.game.venue = { name: v.fullName || null, city: (v.address && v.address.city) || null }; }
  return g;
}

const ayer = f => { const d = new Date(`${f}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };

async function deEspn(ruta, q, ids, espn) {
  if (ruta === "/games" && espn) { const g = await partidoPorId(espn, ids); return g ? [g] : []; }
  if (ruta === "/games/events") return T.eventos(await resumen(espn));
  if (ruta === "/games/statistics/teams") return T.estadisticasEquipos(await resumen(espn), await partidoPorId(espn, ids));
  if (ruta === "/games/statistics/players") return T.estadisticasJugadores(await resumen(espn), ids);
  if (ruta === "/games" && q.h2h) {
    const [a, b] = q.h2h.split("-").map(Number), ts = [];
    for (let t = 2022; t <= temporadaVigente(); t++) ts.push(t);
    return (await Promise.all(ts.map(t => partidosTemporada(t, ids)))).flat().filter(g => [g.teams.home.id, g.teams.away.id].every(i => i === a || i === b));
  }
  if (ruta === "/games" && q.season) {
    const l = Number(q.season) > temporadaVigente() ? [] : await partidosTemporada(Number(q.season), ids);
    return q.team ? l.filter(g => g.teams.home.id === Number(q.team) || g.teams.away.id === Number(q.team)) : l;
  }
  if (ruta === "/games" && q.date) {
    // ESPN agrupa por día de EE.UU.: un partido de la 1:00 en Argentina es del día anterior allá.
    const zona = q.timezone || "UTC", l = (await Promise.all([ayer(q.date), q.date].map(f => conMemoria(`d:${f}`, 6, () => tablero(`dates=${f.replace(/-/g, "")}`))))).flat();
    return l.map(e => T.partido(e, ids)).filter(g => g && new Date(g.game.date.timestamp * 1000).toLocaleDateString("en-CA", { timeZone: zona }) === q.date);
  }
  if (ruta === "/standings") return Number(q.season) > temporadaVigente() ? [] : conMemoria(`pos:${q.season}`, 60, async () => T.posiciones(await pedirEspn(`${POSICIONES}?level=3&season=${q.season}`), q.season));
  if (ruta === "/players") return Number(q.season) === temporadaVigente() ? T.plantel(await pedirEspn(`${ESPN}/teams/${T.ESPN_DE_EQUIPO[q.team]}/roster`), ids) : [];
  throw new Error(`ruta sin traducir: ${ruta}`);
}

const esEquipoNfl = id => !!T.ESPN_DE_EQUIPO[id];
const sinErrores = d => !(d.errors && (Array.isArray(d.errors) ? d.errors.length : Object.keys(d.errors).length));

async function pedirAmericano(rutaCompleta, headers) {
  if (FUENTE_NFL !== "espn") return pedirApi(rutaCompleta, headers);
  const [ruta, resto] = rutaCompleta.split("?"), q = Object.fromEntries(new URLSearchParams(resto));
  try {
    if (ruta === "/teams") { // buscador: los 32 de NFL están fijos; NCAA, de la API
      const t = String(q.search || "").toLowerCase(), nfl = Object.keys(T.EQUIPOS).map(T.equipo).filter(e => e.name.toLowerCase().includes(t));
      const d = await pedirApi(rutaCompleta, headers).catch(() => ({ response: [] }));
      return { errors: [], response: [...nfl, ...(d.response || []).filter(x => !esEquipoNfl((x.team || x).id))] };
    }
    if (ruta === "/games" && q.date) { // un día trae las dos ligas juntas
      const [api, nfl] = await Promise.all([pedirApi(rutaCompleta, headers).catch(e => ({ response: [], errors: [e.message] })), leerIds().then(ids => deEspn(ruta, q, ids)).catch(e => { console.log("nfl-fuente", e.message); return null; })]);
      if (!nfl) return api; // ESPN caído: ese pedido ya trae la NFL
      return { errors: sinErrores(api) || nfl.length ? [] : api.errors, response: [...nfl, ...(api.response || []).filter(g => !(g.league && Number(g.league.id) === 1))] };
    }
    const ids = await leerIds().catch(() => null);
    if (!ids) return pedirApi(rutaCompleta, headers);
    const espn = q.id ? (Number(q.id) >= T.BASE_PARTIDO ? q.id : ids.deApi[q.id]) : null;
    const esNfl = q.id ? !!espn : q.league ? Number(q.league) === 1 : q.team ? esEquipoNfl(q.team) : q.h2h ? q.h2h.split("-").every(esEquipoNfl) : false;
    if (!esNfl) return pedirApi(rutaCompleta, headers);
    return { errors: [], response: await deEspn(ruta, q, ids, espn) };
  } catch (e) { return { errors: [`NFL: ${e.message}`], response: [] }; }
}

module.exports = { pedirAmericano, pedirApi, pedirEspn, tablero, pedirSemana, SEMANAS, temporadaVigente, FUENTE_NFL, ESPN, TZ };
