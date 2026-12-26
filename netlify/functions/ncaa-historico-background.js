// Base propia de NCAA fútbol americano (Division I, FBS y FCS), pedido de Daniel 25/12/2026: partidos
// terminados desde la temporada 2023 con estadísticas de equipo y de cada jugador, todo de ESPN (gratis).
// Store "ncaa-historico", mismo esquema que "nfl-historico" (partido:, equipo:, liga-temporada:) pero en
// versión liviana: sin índices por jugador ni buscador (ver guardarLotePartidosNFL, opciones.liviano).
// Además guarda la posición de cada jugador por equipo y temporada (pos-eq:{equipo}:{temporada}), sacada
// del plantel de ESPN: la usa la pestaña Jugadores para "lo que la defensa le permite al WR2", etc.
//
// Función de fondo (15 min). La dispara ncaa-historico.js cada 15 minutos: mientras falte historial,
// carga temporada por temporada desde donde quedó; cuando termina, una vez por hora suma los partidos
// nuevos de la temporada vigente. Por partido, 1 solo pedido a ESPN (summary). ?reindexar=1 rearma los
// índices desde los partidos guardados; ?reiniciar=1 vuelve a revisar todas las temporadas. Estado:
// https://followbets.netlify.app/.netlify/functions/diagnostico-nfl-historico-estado?liga=ncaa
const { connectLambda, getStore } = require("@netlify/blobs");
const T = require("./lib/nfl-espn");
const { pedirEspn, temporadaVigente, ESPN_NCAA, leerIdsNcaa, esDivisionI } = require("./lib/nfl-fuente");
const { fusionarPartido, claveNflIndiceTemporada, claveNflIndiceEquipo, claveNflPartido } = require("./lib/nfl-historico");

const DESDE = 2023;                 // Daniel: los planteles universitarios cambian mucho, más atrás no suma
const LIMITE_MS = 13 * 60 * 1000;   // las de fondo cortan a los 15 min
const LOTE = 48, SIMULTANEOS = 8;
const SEMANAS = [...Array.from({ length: 17 }, (_, i) => `seasontype=2&week=${i + 1}`), "seasontype=3&week=1", "seasontype=3&week=999"];
const FINAL = ["FT", "AOT"];
const claveCursor = "cursor-ncaa";
const clavePos = (eq, t) => `pos-eq:${eq}:${t}`;

async function enTandas(lista, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < lista.length) { const x = lista[i++]; await fn(x); } })); }
async function conReintento(fn) { for (let i = 0; ; i++) { try { return await fn(); } catch (e) { if (i >= 2) throw e; await new Promise(r => setTimeout(r, 800 * (i + 1))); } } }

// Partidos terminados de una temporada, semana por semana (ESPN no acepta rangos de fechas). FBS (grupo 80)
// y FCS (grupo 81) por separado: el grupo 90 que usa la lista del día trae casi solo FBS.
async function listaTemporada(t, ids) {
  const m = new Map(), fallas = [];
  await enTandas(SEMANAS, 5, async s => {
    try {
      const r = await Promise.all([80, 81].map(gr => conReintento(() => pedirEspn(`${ESPN_NCAA}/scoreboard?groups=${gr}&limit=500&dates=${t}&${s}`)).then(d => d.events || [])));
      r.flat().forEach(e => {
        const g = T.partido(e, ids);
        if (g && Number(g.league.season) === t && FINAL.includes(g.game.status.short) && esDivisionI(g, ids)) m.set(g.game.id, { g, espn: e.id });
      });
    } catch (e) { fallas.push(`${s}: ${e.message}`); }
  });
  return { lista: [...m.values()], fallas };
}

// Índices en memoria durante toda la corrida (equipo: y liga-temporada:), escritos al final de cada
// temporada. Releerlos después de cada lote no sirve: Blobs puede devolver la versión de antes de la
// última escritura y se pierden partidos (pasó en la primera carga, 25/12).
function indices(store, deCero) {
  const eq = new Map(), temp = new Map(), tocados = new Set();
  const leer = (m, k) => m.has(k) ? m.get(k) : m.set(k, deCero ? Promise.resolve([]) : store.get(k, { type: "json" }).catch(() => null).then(x => x || [])).get(k);
  return {
    temporada: t => leer(temp, claveNflIndiceTemporada(t)),
    async sumar(p) {
      const id = p.game.id, fecha = new Date(p.game.date.timestamp * 1000).toISOString(), season = p.league.season, stage = p.game.stage || null, week = p.game.week || null;
      const h = p.teams.home.id, a = p.teams.away.id;
      for (const [t, o, loc] of [[h, a, true], [a, h, false]]) {
        const k = claveNflIndiceEquipo(t), l = await leer(eq, k), e = { gameId: id, fecha, season, stage, week, oponenteId: o, esLocal: loc };
        const i = l.findIndex(x => x.gameId === id); if (i < 0) l.push(e); else l[i] = e; tocados.add(k);
      }
      const kt = claveNflIndiceTemporada(season), lt = await leer(temp, kt);
      if (!lt.some(x => x.gameId === id)) lt.push({ gameId: id, fecha, stage, week, homeId: h, awayId: a });
      tocados.add(kt);
    },
    async escribir() {
      const orden = (x, y) => new Date(y.fecha) - new Date(x.fecha);
      await enTandas([...tocados], 20, async k => { const l = await (eq.get(k) || temp.get(k)); l.sort(orden); await store.setJSON(k, l); });
      tocados.clear();
    }
  };
}

// ?reindexar=1: arma de cero equipo: y liga-temporada: releyendo todos los partido: guardados.
async function reindexar(store, inf) {
  const claves = []; let c;
  do { const pg = await store.list({ prefix: "partido:", cursor: c }); claves.push(...pg.blobs.map(x => x.key)); c = pg.cursor; } while (c);
  const ix = indices(store, true);
  await enTandas(claves, 40, async k => { const p = await store.get(k, { type: "json" }).catch(() => null); if (p && p.game && p.teams) await ix.sumar(p); });
  await ix.escribir();
  inf.reindexados = claves.length;
}

async function procesarPartido({ g, espn }, ids) {
  const s = await conReintento(() => pedirEspn(`${ESPN_NCAA}/summary?event=${espn}`));
  return fusionarPartido(g, T.eventos(s, ids), T.estadisticasEquipos(s, g, ids), T.estadisticasJugadores(s, ids));
}

// Posición de cada jugador del plantel de ESPN, por equipo y temporada. La vigente se refresca cada 7 días.
async function planteles(store, t, equipos, ids, hayTiempo, inf) {
  const vigente = t === temporadaVigente();
  const faltan = [];
  await enTandas(equipos, 10, async eq => {
    const x = await store.get(clavePos(eq, t), { type: "json" }).catch(() => null);
    if (!x || (vigente && Date.now() - x.t > 7 * 86400000)) faltan.push(eq);
  });
  await enTandas(faltan, 5, async eq => {
    if (!hayTiempo()) return;
    const espn = eq >= T.BASE_EQUIPO_NCAA ? eq - T.BASE_EQUIPO_NCAA : ids.eDeApi[eq];
    if (!espn) return;
    try {
      const d = await conReintento(() => pedirEspn(`${ESPN_NCAA}/teams/${espn}/roster${vigente ? "" : `?season=${t}`}`));
      const p = {};
      T.plantel(d, ids).forEach(j => { if (j.position) p[j.id] = j.position; });
      await store.setJSON(clavePos(eq, t), { t: Date.now(), p });
      inf.planteles++;
    } catch (e) { if (inf.errores.length < 30) inf.errores.push(`plantel ${eq}/${t}: ${e.message}`); }
  });
  return faltan.length;
}

exports.handler = async function (event) {
  connectLambda(event);
  const inicio = Date.now(), hayTiempo = () => Date.now() - inicio < LIMITE_MS;
  const store = getStore("ncaa-historico");
  const cursor = (await store.get(claveCursor, { type: "json" }).catch(() => null)) || { idx: 0, terminado: false };
  // ?reiniciar=1: vuelve a revisar todas las temporadas (lo ya guardado no se vuelve a pedir).
  if ((event.queryStringParameters || {}).reiniciar && !cursor.corriendo) { cursor.idx = 0; cursor.terminado = false; }
  if (cursor.corriendo && Date.now() - cursor.corriendo < 15 * 60 * 1000) return { statusCode: 200 };
  const temporadas = []; for (let t = DESDE; t <= temporadaVigente(); t++) temporadas.push(t);
  if (cursor.terminado && cursor.idx < temporadas.length) cursor.terminado = false; // arrancó una temporada nueva
  const pedido = event.queryStringParameters || {};
  if (cursor.terminado && !pedido.reindexar && Date.now() - (cursor.ultimoMantenimiento || 0) < 50 * 60 * 1000) return { statusCode: 200 };
  cursor.corriendo = Date.now();
  await store.setJSON(claveCursor, cursor);

  const inf = { inicio: new Date(inicio).toISOString(), guardados: 0, sinJugadores: 0, planteles: 0, errores: [], temporadas: {} };
  try {
    const q = event.queryStringParameters || {};
    if (q.reindexar) await reindexar(store, inf);
    const ids = await leerIdsNcaa(), ix = indices(store);
    const aRevisar = cursor.terminado ? [temporadaVigente()] : temporadas.slice(cursor.idx);
    for (const t of aRevisar) {
      if (!hayTiempo()) break;
      const { lista, fallas } = await listaTemporada(t, ids);
      const ya = new Set((await ix.temporada(t)).map(e => e.gameId));
      const pend = lista.filter(x => !ya.has(x.g.game.id));
      const it = inf.temporadas[t] = { terminados: lista.length, yaGuardados: ya.size, pendientes: pend.length, semanasConFalla: fallas };
      while (pend.length && hayTiempo()) {
        const lote = pend.splice(0, LOTE);
        await enTandas(lote, SIMULTANEOS, async x => {
          try {
            const p = await procesarPartido(x, ids);
            if (!p.estadisticasJugadores.length) inf.sinJugadores++;
            await store.setJSON(claveNflPartido(p.game.id), p);
            await ix.sumar(p); inf.guardados++;
          } catch (e) { if (inf.errores.length < 30) inf.errores.push(`partido ${x.g.game.id} (ESPN ${x.espn}): ${e.message}`); }
        });
      }
      await ix.escribir();
      it.quedan = pend.length;
      const equipos = [...new Set(lista.flatMap(x => [x.g.teams.home.id, x.g.teams.away.id]))].filter(i => (ids.e[ids.eDeApi[i]] || [])[2]);
      it.plantelesFaltantes = hayTiempo() ? await planteles(store, t, equipos, ids, hayTiempo, inf) : null;
      // Temporada completa: sin pendientes, sin semanas fallidas y con los planteles. Las fallas de un
      // partido puntual no frenan (quedan en errores y se reintentan en la próxima vuelta por la vigente).
      if (!cursor.terminado && !pend.length && !fallas.length && hayTiempo()) cursor.idx = temporadas.indexOf(t) + 1;
      else if (!cursor.terminado) break;
    }
    if (cursor.idx >= temporadas.length) { cursor.terminado = true; cursor.ultimoMantenimiento = Date.now(); }
  } catch (e) { inf.error = e.message; }
  inf.fin = new Date().toISOString();
  cursor.corriendo = 0;
  cursor.ultimo = inf;
  await store.setJSON(claveCursor, cursor);
  return { statusCode: 200 };
};
