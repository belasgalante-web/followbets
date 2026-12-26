// Única puerta de entrada a los datos de fútbol americano. Recibe la misma ruta de siempre
// ("/games?id=…", "/games/statistics/players?id=…") y devuelve {response, errors} con la misma forma:
// NFL y NCAA salen de ESPN (gratis). La API paga (API-Sports) quedó apagada, no borrada.
// Desde el 26/12/2026 (Daniel: desconectarse del todo antes de que venza) ya no hay respaldo automático:
// si ESPN no contesta o un partido viejo no está en las tablas de ids, se devuelve vacío con el error.
//
// Para volver a la API paga: FUENTE_NFL o FUENTE_NCAA = "api". El código anterior queda entero.
const { getStore } = require("@netlify/blobs");
const T = require("./nfl-espn");

const FUENTE_NFL = "espn", FUENTE_NCAA = "espn"; // "espn" | "api"
const API = "https://v1.american-football.api-sports.io";
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/football/nfl";
const ESPN_NCAA = "https://site.api.espn.com/apis/site/v2/sports/football/college-football";
const POSICIONES_NCAA = "https://site.api.espn.com/apis/v2/sports/football/college-football/standings";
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

// NCAA: además {e:{espn:[id, nombre, división, ids repetidos]}}. Lo arma ncaa-ids-armar.
function leerIdsNcaa() {
  return conMemoria("ids-ncaa", 600, async () => {
    const [p, j, e] = await Promise.all(["partidos", "jugadores", "equipos"].map(k => almacen().get(`ids-${k}-ncaa`, { type: "json" })));
    if (!p || !j || !e) throw new Error("faltan los ids de NCAA (ncaa-ids-armar)");
    return { ncaa: true, p, j, e, deApi: Object.fromEntries(Object.entries(p).map(([x, a]) => [a, x])), eDeApi: Object.fromEntries(Object.entries(e).flatMap(([x, a]) => [a[0], ...(a[3] || [])].map(i => [i, x]))) };
  });
}

const temporadaVigente = () => { const d = new Date(); return d.getUTCMonth() >= 7 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; };
const tablero = params => pedirEspn(`${ESPN}/scoreboard?limit=1000&${params}`).then(d => d.events || []);
const tableroNcaa = params => pedirEspn(`${ESPN_NCAA}/scoreboard?groups=90&limit=500&${params}`).then(d => d.events || []);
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
const resumen = (espn, ids) => conMemoria(`s:${ids.ncaa ? "ncaa" : "nfl"}:${espn}`, 6, () => pedirEspn(`${ids.ncaa ? ESPN_NCAA : ESPN}/summary?event=${espn}`));

async function partidoPorId(espn, ids) {
  const s = await resumen(espn, ids), h = s.header || {};
  const g = T.partido({ ...h, id: espn, season: h.season, week: h.week }, ids);
  if (g) { const v = s.gameInfo && s.gameInfo.venue; if (v) g.game.venue = { name: v.fullName || null, city: (v.address && v.address.city) || null }; }
  return g;
}

const ayer = f => { const d = new Date(`${f}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };

// Partidos de un equipo de NCAA en una temporada (no hay calendario entero: son ~1.700 por año).
// Las temporadas terminadas quedan guardadas; a la vigente se le pone encima lo de hoy.
function equipoNcaa(idEq, temporada, ids) {
  const espn = idEq >= T.BASE_EQUIPO_NCAA ? idEq - T.BASE_EQUIPO_NCAA : ids.eDeApi[idEq];
  if (!espn || temporada > temporadaVigente()) return Promise.resolve([]);
  return conMemoria(`eq:${espn}:${temporada}`, 60, async () => {
    const vieja = temporada < temporadaVigente(), clave = `ncaa-eq1:${espn}:${temporada}`;
    const g = vieja && await almacen().get(clave, { type: "json" }).catch(() => null);
    if (g) return g;
    const r = await Promise.all([2, 3].map(t => pedirEspn(`${ESPN_NCAA}/teams/${espn}/schedule?season=${temporada}&seasontype=${t}`)));
    const m = new Map(r.flatMap(d => d.events || []).map(e => T.partido(e, ids)).filter(x => x && Number(x.league.season) === temporada).map(x => [x.game.id, x]));
    if (vieja) { if (m.size) await almacen().setJSON(clave, [...m.values()]).catch(() => {}); return [...m.values()]; }
    const hoy = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const dia = await Promise.all([ayer(hoy), hoy].map(f => conMemoria(`dn:${f}`, 15, () => tableroNcaa(`dates=${f.replace(/-/g, "")}`)).catch(() => [])));
    dia.flat().map(e => T.partido(e, ids)).filter(x => x && m.has(x.game.id)).forEach(x => m.set(x.game.id, x));
    return [...m.values()];
  });
}
// Un día de NCAA: solo partidos con al menos un equipo de Division I (FBS o FCS).
const esDivisionI = (g, ids) => [g.teams.home.id, g.teams.away.id].some(i => (ids.e[ids.eDeApi[i]] || [])[2]);

async function deEspn(ruta, q, ids, espn) {
  if (ruta === "/games" && espn) { const g = await partidoPorId(espn, ids); return g ? [g] : []; }
  if (ruta === "/games/events") return T.eventos(await resumen(espn, ids), ids);
  if (ruta === "/games/statistics/teams") return T.estadisticasEquipos(await resumen(espn, ids), await partidoPorId(espn, ids), ids);
  if (ruta === "/games/statistics/players") return T.estadisticasJugadores(await resumen(espn, ids), ids);
  if (ruta === "/games" && q.h2h) {
    const [a, b] = q.h2h.split("-").map(Number), ts = [];
    for (let t = 2022; t <= temporadaVigente(); t++) ts.push(t);
    return (await Promise.all(ts.map(t => ids.ncaa ? equipoNcaa(a, t, ids) : partidosTemporada(t, ids)))).flat().filter(g => [g.teams.home.id, g.teams.away.id].every(i => i === a || i === b));
  }
  if (ruta === "/games" && q.season && ids.ncaa) return equipoNcaa(Number(q.team), Number(q.season), ids);
  if (ruta === "/games" && q.season) {
    const l = Number(q.season) > temporadaVigente() ? [] : await partidosTemporada(Number(q.season), ids);
    return q.team ? l.filter(g => g.teams.home.id === Number(q.team) || g.teams.away.id === Number(q.team)) : l;
  }
  if (ruta === "/games" && q.date) {
    // ESPN agrupa por día de EE.UU.: un partido de la 1:00 en Argentina es del día anterior allá.
    const zona = q.timezone || "UTC", l = (await Promise.all([ayer(q.date), q.date].map(f => conMemoria(`${ids.ncaa ? "dn" : "d"}:${f}`, 6, () => (ids.ncaa ? tableroNcaa : tablero)(`dates=${f.replace(/-/g, "")}`))))).flat();
    return l.map(e => T.partido(e, ids)).filter(g => g && (!ids.ncaa || esDivisionI(g, ids)) && new Date(g.game.date.timestamp * 1000).toLocaleDateString("en-CA", { timeZone: zona }) === q.date);
  }
  if (ruta === "/standings" && ids.ncaa) return Number(q.season) > temporadaVigente() ? [] : conMemoria(`posn:${q.season}`, 300, async () =>
    (await Promise.all([80, 81].map(g => pedirEspn(`${POSICIONES_NCAA}?group=${g}&season=${q.season}`)))).flatMap(d => T.posiciones(d, q.season, ids)));
  if (ruta === "/standings") return Number(q.season) > temporadaVigente() ? [] : conMemoria(`pos:${q.season}`, 60, async () => T.posiciones(await pedirEspn(`${POSICIONES}?level=3&season=${q.season}`), q.season));
  if (ruta === "/players") return Number(q.season) === temporadaVigente() ? T.plantel(await pedirEspn(ids.ncaa ? `${ESPN_NCAA}/teams/${ids.eDeApi[q.team]}/roster` : `${ESPN}/teams/${T.ESPN_DE_EQUIPO[q.team]}/roster`), ids) : [];
  throw new Error(`ruta sin traducir: ${ruta}`);
}

const esEquipoNfl = id => !!T.ESPN_DE_EQUIPO[id];
const sinErrores = d => !(d.errors && (Array.isArray(d.errors) ? d.errors.length : Object.keys(d.errors).length));
const plano = t => String(t || "").normalize("NFD").replace(/[\u0300-\u036f'’.]/g, "").toLowerCase();
const espnPrendido = liga => (liga === 2 ? FUENTE_NCAA : FUENTE_NFL) === "espn";

async function pedirAmericano(rutaCompleta, headers) {
  const [ruta, resto] = rutaCompleta.split("?"), q = Object.fromEntries(new URLSearchParams(resto));
  try {
    if (ruta === "/teams") { // buscador: los 32 de NFL están fijos; los de NCAA, en la tabla
      const t = plano(q.search), nfl = Object.keys(T.EQUIPOS).map(T.equipo).filter(e => plano(e.name).includes(t));
      const ids = espnPrendido(2) && await leerIdsNcaa().catch(() => null);
      if (ids) return { errors: [], response: [...nfl, ...Object.keys(ids.e).filter(id => ids.e[id][2]).map(id => T.equipoDe({ id }, ids)).filter(e => plano(e.name).includes(t)).sort((a, b) => a.name.length - b.name.length)] };
      if (espnPrendido(2)) return { errors: [], response: nfl }; // sin la tabla de NCAA, solo los de NFL
      const d = await pedirApi(rutaCompleta, headers).catch(() => ({ response: [] }));
      return { errors: [], response: [...nfl, ...(d.response || []).filter(x => !esEquipoNfl((x.team || x).id))] };
    }
    if (ruta === "/games" && q.date) { // un día trae las dos ligas juntas; si ESPN falla en una, esa queda vacía
      const fallas = [];
      const [nfl, ncaa] = await Promise.all([[1, leerIds], [2, leerIdsNcaa]].map(([l, leer]) => espnPrendido(l) ? leer().then(ids => deEspn(ruta, q, ids)).catch(e => { console.log("nfl-fuente", l, e.message); fallas.push(`${l === 1 ? "NFL" : "NCAA"}: ${e.message}`); return []; }) : null));
      if (nfl && ncaa) return { errors: fallas.length === 2 ? fallas : [], response: [...nfl, ...ncaa] };
      // solo si alguna liga se volvió a poner a mano en "api"
      const api = await pedirApi(rutaCompleta, headers), de = l => (api.response || []).filter(g => g.league && Number(g.league.id) === l);
      const response = [...(nfl || de(1)), ...(ncaa || de(2))];
      return { errors: sinErrores(api) || response.length ? [] : api.errors, response };
    }
    // ¿De qué liga es? Por la liga pedida, el equipo o el id del partido.
    const id = Number(q.id), ids = await leerIds().catch(() => null), eq = q.team || (q.h2h && q.h2h.split("-")[0]);
    let liga = q.league ? Number(q.league) : eq ? (esEquipoNfl(eq) ? 1 : 2) : id >= T.BASE_PARTIDO_NCAA ? 2 : id >= T.BASE_PARTIDO || (ids && ids.deApi[id]) ? 1 : 2;
    const tabla = !espnPrendido(liga) ? null : liga === 1 ? ids : await leerIdsNcaa().catch(() => null);
    const espn = !q.id || !tabla ? null : liga === 1 ? (id >= T.BASE_PARTIDO ? id : tabla.deApi[id]) : (id >= T.BASE_PARTIDO_NCAA ? id - T.BASE_PARTIDO_NCAA : tabla.deApi[id]);
    if (!espnPrendido(liga)) return pedirApi(rutaCompleta, headers); // solo si se volvió a poner a mano en "api"
    if (!tabla) return { errors: [`Fútbol americano: no se pudo leer la tabla de ids de ${liga === 1 ? "NFL" : "NCAA"}`], response: [] };
    // Un partido viejo que no está en la tabla (Division II/III de NCAA) solo lo conocía la API paga: queda sin datos.
    if ((q.id && !espn) || (liga === 2 && ruta === "/games" && q.season && !q.team)) return { errors: [], response: [] };
    return { errors: [], response: await deEspn(ruta, q, tabla, espn) };
  } catch (e) { return { errors: [`Fútbol americano: ${e.message}`], response: [] }; }
}

module.exports = { pedirAmericano, leerIds, pedirApi, pedirEspn, leerIdsNcaa, esDivisionI, tablero, tableroNcaa, pedirSemana, SEMANAS, temporadaVigente, FUENTE_NFL, FUENTE_NCAA, ESPN, ESPN_NCAA, TZ };
