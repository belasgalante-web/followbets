// Proxy hacia API-Football (api-sports.io).
// La API key vive en una variable de entorno de Netlify (API_FOOTBALL_KEY),
// nunca se expone en el código del sitio.

// Jugadores de fútbol desde ESPN (migración de jugadores, 31/12/2026): con &jug=espn, stats-multi, match-detail,
// team-squad, player-info y search-player responden los jugadores de ESPN con la misma forma de la API.
const FUT_ESPN = require("./lib/fut-datos-comun");
const BASE_URL = "https://v3.football.api-sports.io";
const { getStore, connectLambda } = require("@netlify/blobs");
const { resolverClave, extraerNombreCompleto, esIdValido } = require("./lib/arbitros-comun");
const MAPEO_ARBITROS = require("./lib/arbitros-mapeo");
const { LIGAS_OBJETIVO } = require("./lib/partidos-comun");
const { pedirAmericano, temporadaVigente, leerIds, leerIdsNcaa } = require("./lib/nfl-fuente"); // fútbol americano: NFL y NCAA por ESPN
const { SIGLA, ESPN_DE_EQUIPO } = require("./lib/nfl-espn");
const DIAS_CACHE_PLANTEL = 7; // el plantel de un equipo no cambia seguido — no hace falta pedirlo de nuevo cada vez

// 26/12/2026 (Daniel: nada de americano depende de API-Sports): la base propia guardó fotos y escudos con la
// dirección de API-Sports. Al salir, se cambian por los de ESPN con las tablas de ids (al revés). Lo que no
// está en las tablas queda como estaba (imagen pública, no usa la clave).
const IMG_API = /https:\/\/media\.api-sports\.io\/american-football\/(players|teams)\/(\d+)\.png/g;
let inversas = null;
async function tablasInversas() {
  if (inversas && Date.now() - inversas.t < 600000) return inversas;
  const al = o => Object.fromEntries(Object.entries(o || {}).map(([e, a]) => [a, e]));
  const [nfl, ncaa] = await Promise.all([leerIds().catch(() => null), leerIdsNcaa().catch(() => null)]);
  inversas = { t: Date.now(), jNfl: al(nfl && nfl.j), jNcaa: al(ncaa && ncaa.j), eNcaa: (ncaa && ncaa.eDeApi) || {} };
  return inversas;
}
async function imagenesAEspn(res) {
  if (!res || !res.isBase64Encoded) return res;
  const txt = Buffer.from(res.body, "base64").toString("utf-8");
  if (!txt.includes("media.api-sports.io/american-football")) return res;
  const t = await tablasInversas();
  const nuevo = txt.replace(IMG_API, (orig, tipo, id) => {
    if (tipo === "players") {
      if (t.jNfl[id]) return `https://a.espncdn.com/i/headshots/nfl/players/full/${t.jNfl[id]}.png`;
      if (t.jNcaa[id]) return `https://a.espncdn.com/i/headshots/college-football/players/full/${t.jNcaa[id]}.png`;
      return orig;
    }
    const e = ESPN_DE_EQUIPO[id];
    if (e && SIGLA[e]) return `https://a.espncdn.com/i/teamlogos/nfl/500/${SIGLA[e]}.png`;
    if (t.eNcaa[id]) return `https://a.espncdn.com/i/teamlogos/ncaa/500/${t.eNcaa[id]}.png`;
    return orig;
  });
  return { ...res, body: Buffer.from(nuevo, "utf-8").toString("base64") };
}

exports.handler = async function (event) {
  return imagenesAEspn(await manejar(event));
};

async function manejar(event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) {
    return respond(500, { error: "Falta configurar API_FOOTBALL_KEY en las variables de entorno de Netlify." });
  }

  const params = event.queryStringParameters || {};
  const action = params.action;
  const headers = { "x-apisports-key": API_KEY };

  try {
    if (action === "countries-flags") {
      const resp = await fetch(`${BASE_URL}/countries`, { headers });
      const data = await resp.json();
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { paises: [], erroresAPI });

      const paises = (data.response || [])
        .filter(p => p.name && p.flag)
        .map(p => ({ nombre: p.name, bandera: p.flag }));
      return respond(200, { paises });
    }

    if (action === "team-info") {
      if (!params.team) return respond(400, { error: "Falta el parámetro 'team'." });
      const resp = await fetch(`${BASE_URL}/teams?id=${encodeURIComponent(params.team)}`, { headers });
      const data = await resp.json();
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { info: null, erroresAPI });

      const item = (data.response || [])[0] || null;
      return respond(200, {
        info: item ? {
          team: item.team,
          venue: item.venue
        } : null
      });
    }

    if (action === "team-next") {
      if (!params.team) return respond(400, { error: "Falta el parámetro 'team'." });
      const cantidad = params.next || 20;
      const resp = await fetch(`${BASE_URL}/fixtures?team=${encodeURIComponent(params.team)}&next=${encodeURIComponent(cantidad)}`, { headers });
      const data = await resp.json();
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { response: [], erroresAPI });
      return respond(200, { response: data.response || [] });
    }

    if (action === "team-squad") {
      if (!params.team) return respond(400, { error: "Falta el parámetro 'team'." });
      if (params.jug === "espn") {
        try { return respond(200, { plantel: await FUT_ESPN.plantelApi(params.team), fuente: "espn" }); }
        catch (e) { return respond(200, { plantel: [], erroresAPI: [e.message] }); }
      }
      const resp = await fetch(`${BASE_URL}/players/squads?team=${encodeURIComponent(params.team)}`, { headers });
      const data = await resp.json();
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { plantel: [], erroresAPI });

      const item = (data.response || [])[0] || null;
      // La API a veces repite cada jugador varias veces en /players/squads (visto 13/10 con
      // Boca: cada jugador x4). Se deja una sola entrada por id.
      const vistos = new Set();
      const plantel = (item ? (item.players || []) : []).filter(j => {
        const k = j && j.id != null ? String(j.id) : null;
        if (!k) return true;
        if (vistos.has(k)) return false;
        vistos.add(k); return true;
      });
      return respond(200, { plantel });
    }

    if (action === "player-info") {
      if (!params.player || !params.season) return respond(400, { error: "Faltan los parámetros 'player' y/o 'season'." });
      if (Number(params.player) >= 3e9) {
        try { return respond(200, { jugador: await FUT_ESPN.fichaApi(params.player), fuente: "espn" }); }
        catch (e) { return respond(200, { jugador: null, erroresAPI: [e.message] }); }
      }
      const resp = await fetch(`${BASE_URL}/players?id=${encodeURIComponent(params.player)}&season=${encodeURIComponent(params.season)}`, { headers });
      const data = await resp.json();
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { jugador: null, erroresAPI });

      const item = (data.response || [])[0] || null;
      return respond(200, {
        jugador: item ? {
          player: item.player,
          statistics: item.statistics || []
        } : null
      });
    }

    if (action === "search-team") {
      if (!params.team) return respond(400, { error: "Falta el parámetro 'team'." });
      const resp = await fetch(`${BASE_URL}/teams?search=${encodeURIComponent(params.team)}`, { headers });
      const data = await resp.json();
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { response: [], erroresAPI });
      return respond(200, data);
    }

    if (action === "search-player") {
      if (!params.player) return respond(400, { error: "Falta el parámetro 'player'." });
      if (params.jug === "espn") {
        try { return respond(200, { response: await FUT_ESPN.buscarApi(params.player), fuente: "espn" }); }
        catch (e) { return respond(200, { response: [], erroresAPI: [e.message] }); }
      }
      // La API exige una liga o equipo junto con "search" — no admite una búsqueda
      // realmente global. Acotamos a las mismas 12 ligas que ya sigue el resto de la
      // app (LIGAS_OBJETIVO, compartida con Games/Predictor/Ranks) en vez de una lista
      // propia de 4 — antes faltaban MLS y Serie A de Brasil, entre otras.
      const season = params.season || new Date().getFullYear();
      // El "search" de la API no matchea bien "nombre apellido" juntos (confirmado: "messi"
      // solo encuentra, "lionel messi" no) — aparenta buscar por apellido, no por el nombre
      // completo, pero no hay garantía de cuál palabra es "la buena" (puede venir con el
      // apellido primero, nombres compuestos, etc.). Para no depender de un criterio frágil
      // tipo "la primera palabra es el nombre", probamos CADA palabra por separado (más la
      // frase completa tal cual la escribió el usuario) contra la API, y juntamos todos los
      // resultados — así cualquier palabra que matchee hace aparecer al jugador, sin importar
      // el orden. La API rechaza términos de menos de 3 caracteres, así que esos se descartan.
      const palabrasPlayer = params.player.trim().split(/\s+/);
      const terminos = [...new Set([params.player.trim(), ...palabrasPlayer])].filter(t => t.length >= 3);
      const resultados = await Promise.all(
        terminos.flatMap(termino =>
          LIGAS_OBJETIVO.map(liga =>
            fetch(`${BASE_URL}/players?search=${encodeURIComponent(termino)}&league=${liga}&season=${season}`, { headers })
              .then(r => r.json())
              .catch(() => ({ response: [] }))
          )
        )
      );
      // Un mismo jugador puede aparecer más de una vez si jugó en más de una de estas
      // ligas la misma temporada (poco común, pero posible) — deduplicamos por ID.
      const vistos = new Set();
      const combinado = [];
      resultados.forEach(r => {
        (r.response || []).forEach(item => {
          if (item.player && !vistos.has(item.player.id)) {
            vistos.add(item.player.id);
            combinado.push(item);
          }
        });
      });
      return respond(200, { response: combinado });
    }

    if (action === "leagues-all") {
      const resp = await fetch(`${BASE_URL}/leagues?current=true`, { headers });
      const data = await resp.json();
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { ligas: [], erroresAPI });

      // enCurso: la temporada vigente ya arrancó y todavía no terminó (hoy entre start y end) y
      // tiene datos (tabla o eventos de partidos). La ficha de liga solo ofrece estas.
      const hoy = new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
      const ligas = (data.response || []).map(item => {
        const temp = (item.seasons || []).find(s => s.current) || null;
        const cov = temp && temp.coverage ? temp.coverage : {};
        const conDatos = !!(cov.standings || (cov.fixtures && cov.fixtures.events));
        return {
          id: item.league.id,
          nombre: item.league.name,
          pais: item.country.name,
          flag: item.country.flag,
          logo: item.league.logo,
          type: item.league.type,
          enCurso: !!(temp && temp.start && temp.end && temp.start <= hoy && hoy <= temp.end && conDatos)
        };
      });
      return respond(200, { ligas });
    }

    if (action === "league-coverage") {
      if (!params.league) return respond(400, { error: "Falta el parámetro 'league'." });
      const resp = await fetch(`${BASE_URL}/leagues?id=${encodeURIComponent(params.league)}`, { headers });
      const data = await resp.json();
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { cobertura: null, erroresAPI });

      const item = (data.response || [])[0] || null;
      const temporadas = item ? (item.seasons || []) : [];
      const actual = temporadas.find(s => s.current) || temporadas[temporadas.length - 1] || null;
      const cobertura = actual && actual.coverage && actual.coverage.fixtures ? {
        lineups: actual.coverage.fixtures.lineups,
        statistics: actual.coverage.fixtures.statistics_fixtures,
        statisticsJugadores: actual.coverage.fixtures.statistics_players
      } : null;

      return respond(200, { cobertura });
    }

    if (action === "fixtures-dia") {
      if (!params.date) return respond(400, { error: "Falta el parámetro 'date'." });
      const resp = await fetch(`${BASE_URL}/fixtures?date=${encodeURIComponent(params.date)}&timezone=America/Argentina/Buenos_Aires`, { headers });
      const data = await resp.json();
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { response: [], erroresAPI });
      return respond(200, { response: data.response || [] });
    }

    // Versión cacheada de fixtures-dia, pensada para el refresco automático de Games (cada
    // 30s en el cliente). Para CUALQUIER fecha mostrada en Games (hoy + los 4 días
    // siguientes) lee primero el Blob (store "games-cache", clave "fixtures-dia-<fecha>")
    // que mantienen al día dos funciones programadas:
    //   - partidos-dia-cache.js: solo el día de HOY, cada 1 minuto (el único que de verdad
    //     cambia en vivo).
    //   - partidos-futuros-cache.js: mañana + los 3 siguientes, cada 5 horas (ahí lo único
    //     que puede cambiar es una reprogramación/suspensión, no un marcador en vivo).
    // Si para esa fecha el Blob todavía no tiene nada guardado (primer arranque, cron recién
    // desplegado, o una fecha fuera de las 5 que cachean los crons) cae a pedir directo una
    // sola vez, y de paso deja el Blob cargado para que la próxima lectura ya lo encuentre —
    // así cualquier fecha queda cubierta aunque su cron todavía no haya corrido.
    if (action === "fixtures-live") {
      // Todos los partidos de fútbol EN VIVO en este momento, sin importar el día en que
      // arrancaron (para el botón "En vivo" de Games: un partido que empezó a las 23:00 sigue
      // visible después de medianoche). Un solo pedido a la API (/fixtures?live=all), con
      // caché compartido de 25 segundos en Blobs para que varios dispositivos mirando a la vez
      // no multipliquen los pedidos.
      const TZ_LIVE = "America/Argentina/Buenos_Aires";
      const store = getStore("games-cache");
      const cacheado = await store.get("fixtures-live", { type: "json" }).catch(() => null);
      if (cacheado && Array.isArray(cacheado.response) && Date.now() - new Date(cacheado.actualizado).getTime() < 25000) {
        return respond(200, { response: cacheado.response, cache: true });
      }
      const resp = await fetch(`${BASE_URL}/fixtures?live=all&timezone=${encodeURIComponent(TZ_LIVE)}`, { headers });
      const data = await resp.json();
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { response: cacheado ? cacheado.response : [], erroresAPI });
      const response = data.response || [];
      store.setJSON("fixtures-live", { actualizado: new Date().toISOString(), response }).catch(() => {});
      return respond(200, { response, cache: false });
    }
    if (action === "fixtures-dia-cache") {
      if (!params.date) return respond(400, { error: "Falta el parámetro 'date'." });
      const TZ_HOY = "America/Argentina/Buenos_Aires";
      const store = getStore("games-cache");
      const clave = `fixtures-dia-${params.date}`;
      const cacheado = await store.get(clave, { type: "json" }).catch(() => null);
      if (cacheado && Array.isArray(cacheado.response)) {
        const antiguedadSegundos = Math.round((Date.now() - new Date(cacheado.actualizado).getTime()) / 1000);
        return respond(200, { response: cacheado.response, cache: { actualizado: cacheado.actualizado, antiguedadSegundos } });
      }

      // Fallback: el caché todavía no tiene nada guardado para esta fecha. Pedimos directo
      // una vez (igual que antes de esta función existir) y dejamos el Blob cargado.
      const resp = await fetch(`${BASE_URL}/fixtures?date=${encodeURIComponent(params.date)}&timezone=${encodeURIComponent(TZ_HOY)}`, { headers });
      const data = await resp.json();
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { response: [], erroresAPI });
      const response = data.response || [];
      store.setJSON(clave, { fecha: params.date, actualizado: new Date().toISOString(), response }).catch(() => {});
      return respond(200, { response, cache: { actualizado: null, antiguedadSegundos: 0 } });
    }

    // Fútbol americano (NFL id=1, NCAA id=2) — misma API key, dominio y forma de datos
    // distintos (acepta filtrar solo por fecha, sin necesitar liga ni temporada).
    //
    // OJO con la zona horaria: /games filtra "date" por día UTC salvo que se le indique otra
    // zona, y los partidos nocturnos de EE.UU. caen del otro lado de la medianoche UTC (el
    // Monday Night Football, 21:15 en Argentina, es 00:15 UTC del día siguiente): aparecían
    // bajo el día equivocado. Por eso se le pasa timezone y, además, no se confía en cómo
    // aplique el filtro de fecha: se piden el día y el siguiente, se juntan sin duplicados y
    // se queda solo con los partidos cuyo día en Argentina es el pedido. Es correcto tanto si
    // la API filtra por la zona indicada como si filtra por UTC. Cuesta 2 pedidos por día.
    if (action === "fixtures-dia-americano") {
      if (!params.date) return respond(400, { error: "Falta el parámetro 'date'." });
      const TZ = "America/Argentina/Buenos_Aires";
      const sig = new Date(`${params.date}T00:00:00Z`);
      if (isNaN(sig.getTime())) return respond(400, { error: "Parámetro 'date' inválido." });
      sig.setUTCDate(sig.getUTCDate() + 1);
      const fechaSiguiente = sig.toISOString().slice(0, 10);

      const pedir = async fecha => {
        return pedirAmericano(`/games?date=${encodeURIComponent(fecha)}&timezone=${encodeURIComponent(TZ)}`, headers);
      };
      const [dia, diaSiguiente] = await Promise.all([pedir(params.date), pedir(fechaSiguiente)]);

      const erroresAPI = extraerErrores(dia);
      if (erroresAPI.length) return respond(200, { response: [], erroresAPI });
      // si el día siguiente cae fuera de la ventana del plan, su error se ignora: solo pierde
      // los partidos nocturnos del último día visible

      const porId = new Map();
      [dia, extraerErrores(diaSiguiente).length ? null : diaSiguiente].forEach(d => {
        (d && d.response || []).forEach(g => { if (g && g.game) porId.set(g.game.id, g); });
      });
      const diaLocal = g => {
        const ts = g.game.date && g.game.date.timestamp;
        return ts ? new Date(ts * 1000).toLocaleDateString("en-CA", { timeZone: TZ }) : null;
      };
      return respond(200, { response: [...porId.values()].filter(g => diaLocal(g) === params.date) });
    }

    // Ficha de partido de fútbol americano. Un partido reparte su información en 4 pedidos
    // distintos de la API (juego, eventos, estadísticas de equipo, estadísticas de jugadores).
    // El plan Pro da 7.500 pedidos por día, pero el frontend igual pide solo las partes
    // que la pestaña abierta necesita (parametro "parts": game,events,teams,players), para no
    // desperdiciar pedidos en datos que el usuario no está mirando.
    // Para partidos ya terminados hace rato (final=1) guardamos cada parte en Blobs: un partido
    // finalizado no cambia, así que la segunda vez que alguien lo abre no gasta ningún pedido.
    if (action === "match-detail-americano") {
      if (!params.id) return respond(400, { error: "Falta el parámetro 'id'." });
      const id = encodeURIComponent(params.id);
      const RUTAS = {
        game: `/games?id=${id}`,
        events: `/games/events?id=${id}`,
        teams: `/games/statistics/teams?id=${id}`,
        players: `/games/statistics/players?id=${id}`
      };
      const partes = (params.parts || "game,events").split(",").map(x => x.trim()).filter(x => RUTAS[x]);
      const finalizado = params.final === "1";
      const store = finalizado ? getStore("nfl-partidos") : null;
      const resultado = {};
      const erroresAPI = [];

      await Promise.all(partes.map(async parte => {
        const clave = `${params.id}:${parte}`;
        if (store && parte !== "game") {
          try {
            const guardado = await store.get(clave, { type: "json" });
            if (guardado) { resultado[parte] = guardado; return; }
          } catch (e) { /* sin caché, seguimos con la API */ }
        }
        const data = await pedirAmericano(`${RUTAS[parte]}`, headers);
        const errores = extraerErrores(data);
        if (errores.length) { erroresAPI.push(...errores); return; }
        const lista = data.response || [];
        resultado[parte] = lista;
        // solo guardamos si vino algo: un resultado vacío puede ser "todavía no procesado"
        if (store && parte !== "game" && lista.length) {
          try { await store.setJSON(clave, lista); } catch (e) { /* no es crítico */ }
        }
      }));

      return respond(200, {
        game: (resultado.game || [])[0] || null,
        events: resultado.events,
        teams: resultado.teams,
        players: resultado.players,
        erroresAPI
      });
    }

    // Tabla de posiciones de fútbol americano — la API devuelve una lista plana de equipos
    // (cada uno con su conferencia y división); el agrupado se hace en el frontend.
    if (action === "standings-americano") {
      if (!params.league || !params.season) return respond(400, { error: "Faltan los parámetros 'league' y 'season'." });
      const data = await pedirAmericano(`/standings?league=${encodeURIComponent(params.league)}&season=${encodeURIComponent(params.season)}`, headers);
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { response: [], erroresAPI });
      return respond(200, { response: data.response || [] });
    }

    // Resuelve una tanda de nombres crudos de árbitro (como vienen de la API) contra el
    // mismo mapeo que ya usa la ficha del partido — así la lista de Partidos muestra el
    // mismo "nombre a mostrar" en vez del nombre crudo, sin tener que pedir el perfil
    // completo de cada árbitro (pesado) para cada fila de la lista.
    if (action === "arbitros-nombres-mostrar") {
      if (!params.nombres) return respond(400, { error: "Falta el parámetro 'nombres'." });
      const nombresCrudos = [...new Set(params.nombres.split("|").map(n => n.trim()).filter(Boolean))];
      const resultado = {};
      nombresCrudos.forEach(nombreCrudo => {
        const nombreLimpio = extraerNombreCompleto(nombreCrudo);
        if (!nombreLimpio) return;
        const { clave } = resolverClave(nombreLimpio);
        const sufijo = clave.replace("arbitro:", "");
        if (esIdValido(sufijo)) resultado[nombreCrudo] = MAPEO_ARBITROS[sufijo][0];
      });
      return respond(200, { resultado });
    }

    if (action === "fixtures-today") {
      if (!params.teamId || !params.date) return respond(400, { error: "Faltan parámetros 'teamId' y/o 'date'." });
      const resp = await fetch(`${BASE_URL}/fixtures?date=${encodeURIComponent(params.date)}&timezone=America/Argentina/Buenos_Aires`, { headers });
      const data = await resp.json();

      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { response: [], erroresAPI });

      const teamIdNum = Number(params.teamId);
      const delEquipo = (data.response || []).filter(f => f.teams.home.id === teamIdNum || f.teams.away.id === teamIdNum);

      return respond(200, { response: delEquipo });
    }

    if (action === "stats-multi") {
      if (!params.fixtures) return respond(400, { error: "Falta el parámetro 'fixtures'." });
      const resp = await fetch(`${BASE_URL}/fixtures?ids=${encodeURIComponent(params.fixtures)}`, { headers });
      const data = await resp.json();

      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { resultados: {}, erroresAPI });

      const resultados = {};
      (data.response || []).forEach(item => {
        resultados[item.fixture.id] = {
          statistics: item.statistics || [],
          players: item.players || [],
          fixture: item
        };
      });

      // 18/12: &half=id1-id2 → además, estadísticas por tiempo (/fixtures/statistics?half=true,
      // un pedido por partido) para apuestas de 1er/2do tiempo. statistics_2h NO incluye el
      // alargue (confirmado con River–Rosario Central del 12/12, que fue a penales).
      const idsMitad = (params.half || "").split("-").filter(id => id && resultados[id]).slice(0, 10);
      await Promise.all(idsMitad.map(async id => {
        try {
          const r = await fetch(`${BASE_URL}/fixtures/statistics?fixture=${encodeURIComponent(id)}&half=true`, { headers });
          const d = await r.json();
          if (extraerErrores(d).length) return;
          const eq = d.response || [];
          resultados[id].statistics1h = eq.map(e => ({ team: e.team, statistics: e.statistics_1h || [] }));
          resultados[id].statistics2h = eq.map(e => ({ team: e.team, statistics: e.statistics_2h || [] }));
        } catch (e) { /* sin estadísticas por tiempo esta vez */ }
      }));

      if (params.jug === "espn") {
        try { await FUT_ESPN.reemplazarPlayers(resultados); }
        catch (e) { Object.values(resultados).forEach(r => { r.players = []; if (r.fixture) r.fixture.players = []; r.jugadoresFuente = "error"; }); }
      }
      return respond(200, { resultados });
    }

    if (action === "match-detail") {
      if (!params.fixture) return respond(400, { error: "Falta el parámetro 'fixture'." });
      const resp = await fetch(`${BASE_URL}/fixtures?id=${encodeURIComponent(params.fixture)}`, { headers });
      const data = await resp.json();

      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { detalle: null, erroresAPI });

      const item = (data.response || [])[0] || null;
      let jugadoresFuente, plantelesEspn;
      if (item && params.jug === "espn") {
        const m = { [item.fixture.id]: { players: item.players, fixture: item } };
        try { await FUT_ESPN.reemplazarPlayers(m, { nacionalidad: true }); jugadoresFuente = m[item.fixture.id].jugadoresFuente; plantelesEspn = m[item.fixture.id].plantelesEspn; }
        catch (e) { item.players = []; jugadoresFuente = "error"; }
      }
      return respond(200, {
        jugadoresFuente, plantelesEspn,
        detalle: item ? {
          fixture: item,
          events: item.events || [],
          lineups: item.lineups || [],
          statistics: item.statistics || [],
          players: item.players || []
        } : null
      });
    }

    if (action === "plantel-fotos") {
      if (!params.team) return respond(400, { error: "Falta el parámetro 'team'." });
      const teamId = params.team;
      const storeFotos = getStore("plantel-fotos");
      const clave = `equipo:${teamId}`;

      if (params.forzar !== "1") {
        const cacheado = await storeFotos.get(clave, { type: "json" }).catch(() => null);
        if (cacheado && (Date.now() - cacheado.timestamp) < DIAS_CACHE_PLANTEL * 86400000) {
          return respond(200, { fotos: cacheado.fotos, cacheado: true });
        }
      }

      const resp = await fetch(`${BASE_URL}/players/squads?team=${encodeURIComponent(teamId)}`, { headers });
      const data = await resp.json();
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { fotos: {}, erroresAPI });

      const plantel = (data.response || [])[0];
      const fotos = {};
      (plantel ? plantel.players || [] : []).forEach(j => { if (j.id && j.photo) fotos[j.id] = j.photo; });

      try { await storeFotos.setJSON(clave, { fotos, timestamp: Date.now() }); } catch (e) { /* si falla el cacheo, igual devolvemos las fotos de esta vez */ }
      return respond(200, { fotos, cacheado: false });
    }

    if (action === "match-injuries") {
      if (!params.fixture) return respond(400, { error: "Falta el parámetro 'fixture'." });
      const resp = await fetch(`${BASE_URL}/injuries?fixture=${encodeURIComponent(params.fixture)}`, { headers });
      const data = await resp.json();

      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { injuries: [], erroresAPI });

      return respond(200, { injuries: data.response || [] });
    }

    if (action === "fixtures-liga") {
      // Todos los partidos de una liga en la temporada vigente (pasados y futuros), para la
      // pestaña Fixtures de la ficha de liga. Variante de fixtures-round sin filtro de ronda.
      // La temporada se elige igual que en "standings" (rango de fechas → flag current → la
      // más reciente), salvo que venga ?season=.
      if (!params.league) return respond(400, { error: "Falta el parámetro 'league'." });
      let season = params.season;
      if (!season) {
        try {
          const respLigas = await fetch(`${BASE_URL}/leagues?id=${encodeURIComponent(params.league)}`, { headers });
          const dataLigas = await respLigas.json();
          const liga = (dataLigas.response || [])[0];
          const temporadas = liga ? (liga.seasons || []) : [];
          const hoy = new Date().toISOString().slice(0, 10);
          const elegida = temporadas.find(s => s.start && s.end && s.start <= hoy && hoy <= s.end)
            || temporadas.find(s => s.current)
            || temporadas.slice().sort((a, b) => b.year - a.year)[0];
          season = elegida ? elegida.year : null;
        } catch (e) { /* sin season: respondemos error abajo */ }
      }
      if (!season) return respond(400, { error: "No se pudo determinar la temporada vigente." });
      const resp = await fetch(`${BASE_URL}/fixtures?league=${encodeURIComponent(params.league)}&season=${encodeURIComponent(season)}&timezone=America/Argentina/Buenos_Aires`, { headers });
      const data = await resp.json();
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { response: [], erroresAPI, season });
      const partidos = (data.response || []).sort((a, b) => new Date(a.fixture.date) - new Date(b.fixture.date));
      return respond(200, { response: partidos, season });
    }
    if (action === "fixtures-round") {
      if (!params.league || !params.season || !params.round) return respond(400, { error: "Faltan parámetros 'league', 'season' y/o 'round'." });
      const resp = await fetch(`${BASE_URL}/fixtures?league=${encodeURIComponent(params.league)}&season=${encodeURIComponent(params.season)}&round=${encodeURIComponent(params.round)}`, { headers });
      const data = await resp.json();

      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { response: [], erroresAPI });

      return respond(200, { response: data.response || [] });
    }

    if (action === "standings") {
      if (!params.league) return respond(400, { error: "Falta el parámetro 'league'." });

      let season = params.season;
      let debugTemporadas = [];
      let debugElegidaPor = "fixture (respaldo)";
      try {
        const respLigas = await fetch(`${BASE_URL}/leagues?id=${encodeURIComponent(params.league)}`, { headers });
        const dataLigas = await respLigas.json();
        const liga = (dataLigas.response || [])[0];
        const temporadas = liga ? (liga.seasons || []) : [];
        const hoy = new Date().toISOString().slice(0, 10);

        debugTemporadas = temporadas.map(s => ({ year: s.year, current: !!s.current, start: s.start, end: s.end }));

        const porFecha = temporadas.find(s => s.start && s.end && s.start <= hoy && hoy <= s.end);
        const porFlag = temporadas.find(s => s.current);
        const masReciente = temporadas.slice().sort((a, b) => b.year - a.year)[0];

        const elegida = porFecha || porFlag || masReciente;
        if (elegida) {
          season = elegida.year;
          debugElegidaPor = porFecha ? "rango de fechas" : (porFlag ? "flag current" : "año más reciente");
        }
      } catch (e) { /* si falla, seguimos con el season que vino del fixture como respaldo */ }

      if (!season) return respond(400, { error: "No se pudo determinar la temporada vigente." });

      const resp = await fetch(`${BASE_URL}/standings?league=${encodeURIComponent(params.league)}&season=${encodeURIComponent(season)}`, { headers });
      const data = await resp.json();

      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { standings: [], erroresAPI, debugTemporadas, debugSeason: season, debugElegidaPor });

      const tabla = (data.response || [])[0];
      const grupos = tabla ? (tabla.league.standings || []) : [];

      const gruposConNombre = grupos.map((g, i) => ({
        nombre: g[0] ? (g[0].group || `Grupo ${i + 1}`) : `Grupo ${i + 1}`,
        equipos: g
      }));

      // Si hay varios grupos y sus nombres siguen el patrón "Torneo - Zona X",
      // nos quedamos con los del torneo donde efectivamente aparece el equipo consultado
      // (más confiable que asumir que el torneo vigente es el último de la lista).
      let gruposFiltrados = gruposConNombre;
      const extraerTorneo = (nombre) => nombre.split(/\s*-\s*(?:Zona|Group)/i)[0].trim();
      const torneos = [...new Set(gruposConNombre.map(g => extraerTorneo(g.nombre)))];
      if (torneos.length > 1) {
        let torneoElegido = null;
        const idsBuscados = [params.team, params.team2].filter(Boolean).map(Number);
        if (idsBuscados.length) {
          const gruposConEquipo = gruposConNombre.filter(g => g.equipos.some(e => idsBuscados.includes(Number(e.team.id))));
          if (gruposConEquipo.length) torneoElegido = extraerTorneo(gruposConEquipo[gruposConEquipo.length - 1].nombre);
        }
        if (!torneoElegido) torneoElegido = torneos[torneos.length - 1];
        gruposFiltrados = gruposConNombre.filter(g => extraerTorneo(g.nombre) === torneoElegido);
      }

      return respond(200, {
        gruposConNombre: gruposFiltrados,
        debugTemporadas, debugSeason: season, debugElegidaPor,
        debugTodosLosGrupos: gruposConNombre.map(g => g.nombre)
      });
    }

    if (action === "tabla-anual") {
      // Tabla Anual del fútbol argentino (Liga Profesional): la API no la da armada —
      // hay que sumar, por cada equipo, sus partidos/puntos/goles del Apertura Y el
      // Clausura. Sumamos SIEMPRE por team.id (el que manda la API para la temporada
      // vigente), sin importar en qué grupo/zona (A o B) haya caído cada torneo — así,
      // si de una temporada a otra algún equipo cambia de zona (o sube/baja de
      // categoría), la suma sigue siendo correcta: un mismo ID aparece como máximo una
      // vez por torneo (Apertura y Clausura), y acá juntamos todas sus apariciones.
      if (!params.league) return respond(400, { error: "Falta el parámetro 'league'." });

      let season = params.season;
      if (!season) {
        try {
          const respLigas = await fetch(`${BASE_URL}/leagues?id=${encodeURIComponent(params.league)}`, { headers });
          const dataLigas = await respLigas.json();
          const liga = (dataLigas.response || [])[0];
          const temporadas = liga ? (liga.seasons || []) : [];
          const hoy = new Date().toISOString().slice(0, 10);
          const porFecha = temporadas.find(s => s.start && s.end && s.start <= hoy && hoy <= s.end);
          const porFlag = temporadas.find(s => s.current);
          const masReciente = temporadas.slice().sort((a, b) => b.year - a.year)[0];
          const elegida = porFecha || porFlag || masReciente;
          season = elegida ? elegida.year : null;
        } catch (e) { /* seguimos sin season si falla, el fetch de standings de abajo va a fallar solo */ }
      }
      if (!season) return respond(400, { error: "No se pudo determinar la temporada vigente." });

      const resp = await fetch(`${BASE_URL}/standings?league=${encodeURIComponent(params.league)}&season=${encodeURIComponent(season)}`, { headers });
      const data = await resp.json();
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { tabla: [], erroresAPI, debugSeason: season });

      const tablaRaw = (data.response || [])[0];
      const grupos = tablaRaw ? (tablaRaw.league.standings || []) : [];

      const porEquipo = new Map();
      grupos.forEach(grupo => {
        grupo.forEach(fila => {
          const id = fila.team.id;
          if (!porEquipo.has(id)) {
            porEquipo.set(id, {
              id,
              nombre: fila.team.name,
              logo: fila.team.logo,
              pj: 0, ganados: 0, empatados: 0, perdidos: 0,
              golesFavor: 0, golesContra: 0, puntos: 0
            });
          }
          const acc = porEquipo.get(id);
          acc.pj += fila.all.played;
          acc.ganados += fila.all.win;
          acc.empatados += fila.all.draw;
          acc.perdidos += fila.all.lose;
          acc.golesFavor += fila.all.goals.for;
          acc.golesContra += fila.all.goals.against;
          acc.puntos += fila.points;
        });
      });

      const tabla = Array.from(porEquipo.values()).map(e => ({ ...e, difGoles: e.golesFavor - e.golesContra }));

      // Orden pedido: Puntos ↓, Dif. de gol ↓, Goles a favor ↓, PJ ↑ (menos partidos
      // jugados primero), Alfabético ↑.
      tabla.sort((a, b) =>
        b.puntos - a.puntos ||
        b.difGoles - a.difGoles ||
        b.golesFavor - a.golesFavor ||
        a.pj - b.pj ||
        a.nombre.localeCompare(b.nombre)
      );

      return respond(200, { tabla, debugSeason: season });
    }

    if (action === "team-last") {
      if (!params.team || !params.last) return respond(400, { error: "Faltan parámetros 'team' y/o 'last'." });
      const cantidadPedida = Number(params.last);
      // La API no filtra por "jugado" dentro de 'last' — partidos postergados o suspendidos
      // pueden colarse sin resultado. Pedimos de más y nos quedamos solo con los finalizados
      // (o, si se pide con incluirEnVivo=1, también los que se están jugando ahora mismo —
      // lo usa el calendario de equipos favoritos, para que un partido en curso no quede en
      // un limbo entre "próximos" — ya arrancó, no aparece más ahí — y "finalizados").
      const cantidadAPedir = Math.min(cantidadPedida * 2, 40);
      const resp = await fetch(`${BASE_URL}/fixtures?team=${encodeURIComponent(params.team)}&last=${cantidadAPedir}`, { headers });
      const data = await resp.json();

      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { response: [], erroresAPI });

      // Con incluirEnVivo=1 no armamos una lista cerrada de códigos "en vivo" — la API tiene
      // varios (entretiempo, prórroga, etc.) y es fácil que se escape alguno. Mejor al revés:
      // se descartan los que NUNCA tienen datos de partido jugado (no arrancó o no se jugó), y
      // se deja pasar cualquier otra cosa (finalizado o en curso, sea el código que sea).
      const nuncaJugado = ["NS", "TBD", "PST", "CANC", "ABD", "AWD", "WO"];
      const permitidos = params.incluirEnVivo === "1"
        ? f => !nuncaJugado.includes(f.fixture.status.short)
        : f => ["FT", "AET", "PEN"].includes(f.fixture.status.short);
      const finalizados = (data.response || [])
        .filter(permitidos)
        .slice(0, cantidadPedida);

      return respond(200, { response: finalizados });
    }

    if (action === "h2h") {
      if (!params.teams || !params.last) return respond(400, { error: "Faltan parámetros 'teams' y/o 'last'." });
      const resp = await fetch(`${BASE_URL}/fixtures/headtohead?h2h=${encodeURIComponent(params.teams)}&last=${encodeURIComponent(params.last)}`, { headers });
      const data = await resp.json();

      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { response: [], erroresAPI });

      return respond(200, { response: data.response || [] });
    }

    // Fútbol americano: mismo par de acciones que football ya tiene (team-last / team-next),
    // pero adaptadas a una diferencia real confirmada con la API: acá /games NO acepta
    // &last=/&next= ("The Last field do not exist") — hace falta pedir por &season= y
    // filtrar/ordenar acá mismo. Devuelve partidos CRUDOS de la API (no normalizados); eso
    // lo hace el frontend con normalizarPartidoAmericano().
    // Enero y febrero siguen siendo la temporada anterior (playoffs): con el año calendario, los
    // próximos partidos quedaban vacíos desde el 1 de enero.
    const TEMPORADA_ACTUAL_AMERICANO = temporadaVigente();

    if (action === "team-last-americano") {
      if (!params.team || !params.last) return respond(400, { error: "Faltan parámetros 'team' y/o 'last'." });
      const cantidadPedida = Number(params.last);
      // Recién empezada la temporada, un equipo puede tener muy pocos partidos jugados en el
      // año actual — se completa con la temporada anterior para poder llegar a la cantidad
      // pedida igual.
      const [dActual, dAnterior] = await Promise.all([
        pedirAmericano(`/games?team=${encodeURIComponent(params.team)}&season=${TEMPORADA_ACTUAL_AMERICANO}`, headers),
        pedirAmericano(`/games?team=${encodeURIComponent(params.team)}&season=${TEMPORADA_ACTUAL_AMERICANO - 1}`, headers)
      ]);
      const erroresAPI = extraerErrores(dActual);
      if (erroresAPI.length) return respond(200, { response: [], erroresAPI });
      const todos = [...(dActual.response || []), ...(extraerErrores(dAnterior).length ? [] : (dAnterior.response || []))];
      // Mismo criterio que team-last: con incluirEnVivo=1 se descarta solo lo que nunca tuvo
      // datos de partido jugado, en vez de enumerar todos los códigos "en vivo" posibles (que
      // en americano incluyen cosas como "End of Period" entre cuartos, fácil de pasar por alto).
      const nuncaJugadoAmericano = ["NS", "TBD", "PST", "CANC", "ABD", "AWD", "WO"];
      const permitidosAmericano = params.incluirEnVivo === "1"
        ? g => g.game && g.game.status && !nuncaJugadoAmericano.includes(g.game.status.short)
        : g => g.game && g.game.status && ["FT", "AOT"].includes(g.game.status.short);
      // sinPretemporada=1 (pestaña Líneas de NFL, pedido de Daniel 04/10): los partidos de
      // pretemporada ("Pre Season") son amistosos y se descartan ANTES de cortar en `last`, así
      // la muestra sigue teniendo la cantidad pedida de partidos oficiales.
      const esPretemporada = g => /pre/i.test(String((g.game && g.game.stage) || ""));
      const finalizados = todos
        .filter(permitidosAmericano)
        .filter(g => params.sinPretemporada !== "1" || !esPretemporada(g))
        .sort((a, b) => b.game.date.timestamp - a.game.date.timestamp)
        .slice(0, cantidadPedida);
      return respond(200, { response: finalizados });
    }

    if (action === "team-next-americano") {
      if (!params.team) return respond(400, { error: "Falta el parámetro 'team'." });
      const cantidad = Number(params.next) || 10;
      const data = await pedirAmericano(`/games?team=${encodeURIComponent(params.team)}&season=${TEMPORADA_ACTUAL_AMERICANO}`, headers);
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { response: [], erroresAPI });
      const proximos = (data.response || [])
        .filter(g => g.game && g.game.status && g.game.status.short === "NS")
        .sort((a, b) => a.game.date.timestamp - b.game.date.timestamp)
        .slice(0, cantidad);
      return respond(200, { response: proximos });
    }

    // Búsqueda de equipos en NFL y NCAA a la vez (dos pedidos, un solo resultado combinado)
    // — para el buscador global. Cada equipo lleva la liga de origen adentro para poder abrir
    // la ficha correcta después.
    // Un único pedido, SIN &league= — confirmado con un diagnóstico real que /teams?search=
    // solo (sin liga) ya encuentra equipos de NFL sin problema; agregarle &league= a la
    // búsqueda es lo que probablemente rompía esto (NFL no aparecía, y en NCAA faltaban
    // equipos como "Indiana" — el buscador de la API no está pensado para combinarse con un
    // filtro de liga). El producto de fútbol americano parece manejar NFL y NCAA como un
    // mismo catálogo de equipos, no dos búsquedas separadas.
    if (action === "search-team-americano") {
      if (!params.team) return respond(400, { error: "Falta el parámetro 'team'." });
      const data = await pedirAmericano(`/teams?search=${encodeURIComponent(params.team)}`, headers);
      const errores = extraerErrores(data);
      if (errores.length) return respond(200, { response: [], erroresAPI: errores });
      const normalizado = (data.response || []).map(item => {
        const team = item.team || item;
        // Confirmado con un caso real: "country" venía como objeto ({name,code,flag}, igual
        // que en /standings), no como texto — se mostraba "[object Object]" en pantalla.
        const paisTexto = team.country && typeof team.country === "object" ? team.country.name : team.country;
        return { team: { id: team.id, name: team.name, logo: team.logo || null, country: paisTexto || "USA" } };
      });
      return respond(200, { response: normalizado });
    }

    if (action === "h2h-americano") {
      if (!params.teams || !params.last) return respond(400, { error: "Faltan parámetros 'teams' y/o 'last'." });
      // Acá "last" tampoco existe como parámetro — a diferencia de team-last, esta consulta
      // no pidió "season" como obligatorio en la prueba real, así que se pide entera y se
      // recorta acá.
      const data = await pedirAmericano(`/games?h2h=${encodeURIComponent(params.teams)}`, headers);
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) return respond(200, { response: [], erroresAPI });
      const partidos = (data.response || [])
        .sort((a, b) => b.game.date.timestamp - a.game.date.timestamp)
        .slice(0, Number(params.last));
      return respond(200, { response: partidos });
    }

    // Estadísticas de equipo de varios partidos de fútbol americano a la vez, para H2H y
    // Líneas (mercados más allá de Puntos: yardas/intentos de pase y carrera, goles de campo).
    // A diferencia de "stats-multi" de fútbol, esta API no tiene un endpoint bulk para esto
    // (/games/statistics/teams solo acepta UN id por pedido) — se pide de a un partido por
    // vez, en paralelo, y el que falle queda simplemente afuera del resultado (no rompe el resto).
    if (action === "stats-multi-americano") {
      if (!params.games) return respond(400, { error: "Falta el parámetro 'games'." });
      const ids = params.games.split(',').map(x => x.trim()).filter(Boolean).slice(0, 20);
      const resultados = {};
      await Promise.all(ids.map(async id => {
        try {
          const data = await pedirAmericano(`/games/statistics/teams?id=${encodeURIComponent(id)}`, headers);
          const errores = extraerErrores(data);
          if (errores.length) return; // este partido queda sin stats, no frena a los demás
          resultados[id] = data.response || [];
        } catch (e) { /* este partido queda sin stats */ }
      }));
      return respond(200, { resultados });
    }

    // Roster NFL (5 botones de grupo de estadísticas: Pases/Carreras/Recepciones/Defensa/
    // Patadas) — a diferencia de TODAS las demás acciones de este archivo, esta NO llama a la
    // API en vivo: lee la base histórica propia (store "nfl-historico", ver
    // lib/nfl-historico.js), que ya tiene guardado partido a partido a cada jugador. El
    // filtro (solo jugadores con algún valor en las columnas del botón) y el orden dentro de
    // cada botón se hacen en el frontend, no acá — esto devuelve los totales de temporada de
    // TODO el plantel, ya combinados (fumbles con carrera/recepción, intercepciones con
    // defensa, según el comentario de CATEGORIAS_JUGADOR).
    if (action === "nfl-roster") {
      if (!params.team) return respond(400, { error: "Falta el parámetro 'team'." });
      try {
        const { claveNflIndiceEquipoJugadores, claveNflIndiceJugador, claveNflPerfilJugador, claveNflIndiceEquipo } = require("./lib/nfl-historico");
        const storeHist = getStore("nfl-historico");
        const teamId = Number(params.team);

        // OJO: "season" se guarda como STRING en los índices (confirmado con datos reales,
        // ej. "2026"), no como number — por eso todas las comparaciones de acá usan
        // Number(e.season)===season en vez de === directo, que nunca matchearía.
        let season = params.season ? Number(params.season) : TEMPORADA_ACTUAL_AMERICANO;
        // 28/12/2026: los ids de equipos de NCAA y NFL pueden coincidir, así que la app avisa la liga (&liga=2).
        if (String(params.liga) === "2") {
          const ncaa = await rosterNcaaDesdePartidos(teamId, season, !params.season);
          return respond(200, ncaa || { season, jugadores: [], partidosEquipo: [] });
        }
        const listaEquipoJug = (await storeHist.get(claveNflIndiceEquipoJugadores(teamId), { type: "json" }).catch(() => null)) || [];
        let playerIds = [...new Set(listaEquipoJug.filter(e => Number(e.season) === season).map(e => e.playerId))];

        // Recién arrancada la temporada actual puede no haber partidos jugados todavía con
        // esa temporada en el índice — mismo criterio de "caer a la anterior" que ya usa
        // team-last-americano.
        if (!playerIds.length && !params.season && season === TEMPORADA_ACTUAL_AMERICANO) {
          season = TEMPORADA_ACTUAL_AMERICANO - 1;
          playerIds = [...new Set(listaEquipoJug.filter(e => Number(e.season) === season).map(e => e.playerId))];
        }

        if (!playerIds.length) return respond(200, { season, jugadores: [] });

        const [indicesJugador, perfiles] = await Promise.all([
          Promise.all(playerIds.map(id => storeHist.get(claveNflIndiceJugador(id), { type: "json" }).catch(() => null))),
          Promise.all(playerIds.map(id => storeHist.get(claveNflPerfilJugador(id), { type: "json" }).catch(() => null)))
        ]);

        const imagenesValidas = await imagenesValidasNFL(storeHist, playerIds.map((id, i) => ({ playerId: id, imagen: perfiles[i] && perfiles[i].imagen })));

        const jugadores = playerIds.map((playerId, i) => {
          const entradas = (indicesJugador[i] || []).filter(e => Number(e.season) === season && Number(e.teamId) === teamId);
          const perfil = perfiles[i] || {};
          return {
            playerId,
            nombre: perfil.nombre || null,
            imagen: imagenesValidas.get(playerId) || null,
            posicion: perfil.posicion || null,
            ...calcularStatsRosterJugadorNFL(entradas),
            // 21/12: valores partido por partido para la tabla de calor del Roster (mismo
            // diseño que Plantel de fútbol). Solo los partidos en que el jugador figura.
            porPartido: entradas.map(e => ({ gameId: e.gameId, v: valoresPartidoNFL(e) }))
          };
        }).filter(j => j.nombre); // sin nombre = perfil roto/nunca completado, no sirve mostrarlo

        // Partidos del equipo en la temporada (columnas de la tabla), del más viejo al más nuevo.
        const listaEquipo = (await storeHist.get(claveNflIndiceEquipo(teamId), { type: "json" }).catch(() => null)) || [];
        const partidosEquipo = listaEquipo.filter(e => Number(e.season) === season)
          .sort((x, y) => new Date(x.fecha) - new Date(y.fecha))
          .map(e => ({ gameId: e.gameId, fecha: e.fecha, week: e.week, oponenteId: e.oponenteId, esLocal: e.esLocal }));

        return respond(200, { season, jugadores, partidosEquipo });
      } catch (err) {
        return respond(502, { error: "No se pudo calcular el Roster.", detalle: err.message });
      }
    }

    // Pestaña "Jugadores" de un partido NFL no arrancado: para CADA equipo, el QB/RB/WR
    // principal (elegido automáticamente por volumen de temporada) enfrentado contra lo que
    // la DEFENSA RIVAL viene permitiendo en esa misma categoría — ver el mock aprobado.
    // Tampoco llama a la API en vivo: relee, por cada equipo, sus propios partidos YA
    // GUARDADOS (partido:{gameId}, ≤ ~17 por equipo) — de un mismo partido salen a la vez las
    // estadísticas propias (lado ofensivo) y lo que le permitió al rival (lado defensivo), así
    // que una sola tanda de lecturas por equipo alcanza para las dos cosas.
    // Pestaña Jugadores nueva (25/12/2026, opción A elegida por Daniel): una sola acción para NFL
    // (store nfl-historico) y NCAA (store ncaa-historico, ?liga=2). Por equipo: sus jugadores de ataque
    // con los últimos 10 partidos que jugaron, y lo que su defensa le permitió a cada posición del rival
    // en sus últimos 10 (la app elige el WR2, el TE1, etc., y el mercado). Guardado 2 horas.
    if (action === "americano-jugadores") {
      if (!params.home || !params.away) return respond(400, { error: "Faltan los parámetros 'home' y/o 'away'." });
      try {
        const liga = Number(params.liga) === 2 ? 2 : 1;
        const store = getStore(liga === 2 ? "ncaa-historico" : "nfl-historico");
        const clave = `cache-jugadores:${params.home}-${params.away}`;
        const guardado = !params.fresco && await store.get(clave, { type: "json" }).catch(() => null);
        if (guardado && Date.now() - guardado.t < 2 * 3600000) return respond(200, guardado.d);
        const [home, away] = await Promise.all([params.home, params.away].map(id => ladoJugadoresAmericano(store, liga, Number(id), TEMPORADA_ACTUAL_AMERICANO)));
        const d = { liga, home, away };
        if (home.partidos || away.partidos) await store.setJSON(clave, { t: Date.now(), d }).catch(() => {});
        return respond(200, d);
      } catch (err) {
        return respond(502, { error: "No se pudo calcular la pestaña Jugadores.", detalle: err.message });
      }
    }

    if (action === "nfl-matchup-jugadores") {
      if (!params.home || !params.away) return respond(400, { error: "Faltan los parámetros 'home' y/o 'away'." });
      try {
        const storeHist = getStore("nfl-historico");
        const homeId = Number(params.home), awayId = Number(params.away);
        const seasonPedida = params.season ? Number(params.season) : TEMPORADA_ACTUAL_AMERICANO;

        const [perfilHome, perfilAway] = await Promise.all([
          calcularPerfilEquipoNFL(storeHist, homeId, seasonPedida),
          calcularPerfilEquipoNFL(storeHist, awayId, seasonPedida)
        ]);

        return respond(200, {
          season: seasonPedida,
          home: armarLadoMatchupNFL(perfilHome, perfilAway),
          away: armarLadoMatchupNFL(perfilAway, perfilHome)
        });
      } catch (err) {
        return respond(502, { error: "No se pudo calcular la pestaña Jugadores.", detalle: err.message });
      }
    }

    // Ficha de jugador NFL: perfil (jugador-perfil:{id}) + totales de temporada por
    // categoría (misma agregación que ya usa el Roster) + partido a partido (una fila por
    // cada partido que el EQUIPO jugó esa temporada — si el jugador no tiene entrada en
    // jugador:{id} para ese gameId, es porque no jugó: inactivo/lesionado/etc., igual que
    // "No jugó" en la ficha de jugador de fútbol). No llama a la API en vivo: todo sale de
    // la base histórica ya guardada (jugador-perfil, jugador, equipo, partido).
    if (action === "nfl-jugador-perfil") {
      if (!params.player) return respond(400, { error: "Falta el parámetro 'player'." });
      try {
        const { claveNflPerfilJugador, claveNflIndiceJugador, claveNflIndiceEquipo, claveNflPartido } = require("./lib/nfl-historico");
        const storeHist = getStore("nfl-historico");
        const playerId = Number(params.player);

        const perfil = await storeHist.get(claveNflPerfilJugador(playerId), { type: "json" }).catch(() => null);
        if (!perfil || !perfil.nombre) return respond(200, { jugador: null });

        const indiceJugador = (await storeHist.get(claveNflIndiceJugador(playerId), { type: "json" }).catch(() => null)) || [];
        if (!indiceJugador.length) return respond(200, { jugador: null });

        // Temporada: la pedida, o si no se pidió ninguna, la más reciente en la que el
        // jugador tiene partidos guardados (OJO: "season" es STRING en los índices).
        const seasonsConDatos = [...new Set(indiceJugador.map(e => Number(e.season)))].sort((a, b) => b - a);
        let season = params.season ? Number(params.season) : seasonsConDatos[0];
        let entradasJugador = indiceJugador.filter(e => Number(e.season) === season);
        if (!entradasJugador.length) { season = seasonsConDatos[0]; entradasJugador = indiceJugador.filter(e => Number(e.season) === season); }
        if (!entradasJugador.length) return respond(200, { jugador: null });

        // El equipo se toma de las propias entradas de esa temporada (más confiable que el
        // perfil si hubo trade a mitad de año: nos quedamos con el más reciente).
        const teamId = entradasJugador[0].teamId;
        entradasJugador = entradasJugador.filter(e => Number(e.teamId) === Number(teamId));

        const categorias = calcularStatsRosterJugadorNFL(entradasJugador);

        const indiceEquipo = (await storeHist.get(claveNflIndiceEquipo(teamId), { type: "json" }).catch(() => null)) || [];
        const juegosTemporada = indiceEquipo.filter(e => Number(e.season) === season).sort((a, b) => new Date(b.fecha) - new Date(a.fecha));
        const partidos = await Promise.all(juegosTemporada.map(j => storeHist.get(claveNflPartido(j.gameId), { type: "json" }).catch(() => null)));

        const entradasPorGameId = new Map(entradasJugador.map(e => [e.gameId, e]));
        const imagenesValidas = await imagenesValidasNFL(storeHist, [{ playerId, imagen: perfil.imagen }]);

        let equipoInfo = null;
        const partidosJugador = juegosTemporada.map((j, i) => {
          const partido = partidos[i];
          const rivalEquipoRaw = partido && partido.teams ? (Number(partido.teams.home && partido.teams.home.id) === Number(teamId) ? partido.teams.away : partido.teams.home) : null;
          const propioEquipoRaw = partido && partido.teams ? (Number(partido.teams.home && partido.teams.home.id) === Number(teamId) ? partido.teams.home : partido.teams.away) : null;
          if (!equipoInfo && propioEquipoRaw) equipoInfo = { id: teamId, nombre: propioEquipoRaw.name, logo: propioEquipoRaw.logo || null };
          const rival = rivalEquipoRaw ? { id: rivalEquipoRaw.id, nombre: rivalEquipoRaw.name, logo: rivalEquipoRaw.logo || null } : null;

          const entrada = entradasPorGameId.get(j.gameId);
          if (!entrada) return { gameId: j.gameId, week: j.week, fecha: j.fecha, rival, noJugo: true };

          return { gameId: j.gameId, week: j.week, fecha: j.fecha, rival, noJugo: false, categorias: calcularStatsUnPartidoNFL(entrada) };
        });

        return respond(200, {
          jugador: {
            playerId, season, teamId,
            nombre: perfil.nombre,
            imagen: imagenesValidas.get(playerId) || null,
            posicion: perfil.posicion || null,
            dorsal: perfil.dorsal != null ? perfil.dorsal : null,
            altura: alturaEnMetrosNFL(perfil.altura),
            peso: pesoEnKgNFL(perfil.peso),
            universidad: perfil.universidad || null,
            experiencia: perfil.experiencia != null ? perfil.experiencia : null,
            edad: perfil.edad != null ? perfil.edad : null,
            equipo: equipoInfo,
            categorias,
            partidos: partidosJugador
          }
        });
      } catch (err) {
        return respond(502, { error: "No se pudo cargar el jugador.", detalle: err.message });
      }
    }

    // Buscador global (jugadores NFL) — a diferencia de search-player (fútbol, /players?search=
    // por liga contra la API en vivo), acá no hay un endpoint equivalente que busque por nombre
    // en todas las ligas/equipos de una — se usa el índice liviano que mantienen
    // guardarLotePartidosNFL / guardarPerfilesJugadorNFL en lib/nfl-historico.js
    // (indice-busqueda-jugadores), igual que arbitros-buscar.js hace con su mapeo estático.
    if (action === "nfl-buscar-jugador") {
      const q = (params.player || "").trim();
      if (q.length < 3) return respond(200, { response: [] });
      try {
        const { claveNflIndiceBusquedaJugadores } = require("./lib/nfl-historico");
        const { normalizarParaMatch } = require("./lib/arbitros-comun");
        const storeHist = getStore("nfl-historico");
        const indice = (await storeHist.get(claveNflIndiceBusquedaJugadores(), { type: "json" }).catch(() => null)) || [];
        const qNorm = normalizarParaMatch(q);
        const resultados = indice
          .filter(e => e.nombre && normalizarParaMatch(e.nombre).includes(qNorm))
          .sort((a, b) => a.nombre.localeCompare(b.nombre))
          .slice(0, 15);
        return respond(200, { response: resultados });
      } catch (err) {
        return respond(502, { error: "No se pudo buscar jugadores de NFL.", detalle: err.message });
      }
    }

    return respond(400, { error: "Acción inválida. Usá search-team, fixtures-today, fixtures-dia, stats-multi, match-detail, match-injuries, standings, tabla-anual, team-last, h2h, match-detail-americano, standings-americano, team-last-americano, h2h-americano, stats-multi-americano, nfl-roster, nfl-matchup-jugadores, nfl-jugador-perfil o nfl-buscar-jugador." });
  } catch (err) {
    return respond(502, { error: "No se pudo contactar a API-Football.", detalle: err.message });
  }
};

// ---------- Agregación de temporada para el Roster NFL ----------
// "entradas" es la lista de líneas jugador:{playerId} de UN jugador (ya filtradas por
// temporada+equipo), cada una con .estadisticas = {pase|corrida|recepcion|defensa|patada|
// fumbles|intercepciones: [{name, value}]} — la forma cruda que guarda extraerLineasJugadores
// (lib/nfl-historico.js). Nombres de campo confirmados con datos reales (diagnostico-nfl-
// campos-jugador sobre los 1137 partidos guardados), no inventados.

function statValorNFL(entrada, categoria, nombreCampo) {
  const arr = entrada.estadisticas && entrada.estadisticas[categoria];
  if (!arr) return null;
  const stat = arr.find(x => x.name === nombreCampo);
  return stat ? stat.value : null;
}
function numDeNFL(v) {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isNaN(n) ? null : n;
}
// Suma un campo numérico a través de todos los partidos — 0 si el jugador nunca tuvo esa
// categoría (no jugó esa faceta, no "no hay dato").
function sumarCampoNFL(entradas, categoria, nombreCampo) {
  let total = 0;
  entradas.forEach(e => {
    const n = numDeNFL(statValorNFL(e, categoria, nombreCampo));
    if (n !== null) total += n;
  });
  return total;
}
// Máximo de un campo (para "+Larga"/"+Largo") — null si nunca apareció (distinto de 0, que
// sí puede ser un valor real de una jugada).
function maximoCampoNFL(entradas, categoria, nombreCampo) {
  let max = null;
  entradas.forEach(e => {
    const n = numDeNFL(statValorNFL(e, categoria, nombreCampo));
    if (n !== null && (max === null || n > max)) max = n;
  });
  return max;
}
// Campos tipo "23/41" o "4/4" — se suman numerador y denominador por separado a través de
// los partidos (no se puede promediar el string).
function sumarFraccionNFL(entradas, categoria, nombreCampo) {
  let num = 0, den = 0;
  entradas.forEach(e => {
    const v = statValorNFL(e, categoria, nombreCampo);
    if (typeof v !== "string" || v.indexOf("/") === -1) return;
    const partes = v.split("/");
    const n = Number(partes[0]), d = Number(partes[1]);
    if (!Number.isNaN(n)) num += n;
    if (!Number.isNaN(d)) den += d;
  });
  return { num, den };
}
function redondear1NFL(n) { return Math.round(n * 10) / 10; }
// La API devuelve altura/peso en imperial ("6' 3\"", "223 lbs") — la app usa métrico en
// todos lados, así que se convierte acá (en la lectura, no al guardar) para no perder el
// dato original si algún día hace falta. Si el formato no matchea (no debería, pero por
// las dudas), se devuelve el string tal cual en vez de romper la ficha.
function alturaEnMetrosNFL(altura) {
  if (!altura) return null;
  const m = String(altura).match(/(\d+)\s*'\s*(\d+)/);
  if (!m) return altura;
  const metros = (Number(m[1]) * 12 + Number(m[2])) * 0.0254;
  return `${metros.toFixed(2)} m`;
}
function pesoEnKgNFL(peso) {
  if (!peso) return null;
  const m = String(peso).match(/(\d+(?:\.\d+)?)/);
  if (!m) return peso;
  const kg = Number(m[1]) * 0.453592;
  return `${Math.round(kg)} kg`;
}
function clampNFL(n, min, max) { return Math.max(min, Math.min(max, n)); }
// Fórmula estándar de passer rating de la NFL, calculada sobre los TOTALES de temporada
// (no promediando el rating de cada partido, que da un número distinto y menos preciso).
function ratingNFL(comp, att, yds, td, int) {
  if (!att) return null;
  const a = clampNFL(((comp / att) - 0.3) * 5, 0, 2.375);
  const b = clampNFL(((yds / att) - 3) * 0.25, 0, 2.375);
  const c = clampNFL((td / att) * 20, 0, 2.375);
  const d = clampNFL(2.375 - ((int / att) * 25), 0, 2.375);
  return redondear1NFL(((a + b + c + d) / 6) * 100);
}

// Valores de UN partido para los mercados de jugador del Roster (tabla de calor). 0 si el
// jugador figura en el partido pero no tuvo esa faceta.
function valoresPartidoNFL(e) {
  const n = (cat, campo) => numDeNFL(statValorNFL(e, cat, campo)) || 0;
  const compAtt = statValorNFL(e, "pase", "comp att");
  const comp = (typeof compAtt === "string" && compAtt.includes("/")) ? (Number(compAtt.split("/")[0]) || 0) : 0;
  return {
    pyds: n("pase", "yards"), comp, ptd: n("pase", "passing touch downs"), int: n("pase", "interceptions"),
    ryds: n("corrida", "yards"), acar: n("corrida", "total rushes"),
    recyds: n("recepcion", "yards"), rec: n("recepcion", "total receptions"), tgt: n("recepcion", "targets"),
    td: n("corrida", "rushing touch downs") + n("recepcion", "receiving touch downs"),
    sacks: n("defensa", "sacks"), tack: n("defensa", "tackles")
  };
}

function calcularStatsRosterJugadorNFL(entradas) {
  // ---- Pases ----
  const compAtt = sumarFraccionNFL(entradas, "pase", "comp att");
  const pasYds = sumarCampoNFL(entradas, "pase", "yards");
  const pasTD = sumarCampoNFL(entradas, "pase", "passing touch downs");
  const pasInt = sumarCampoNFL(entradas, "pase", "interceptions");
  const pasRating = ratingNFL(compAtt.num, compAtt.den, pasYds, pasTD, pasInt);
  const pasPctComp = compAtt.den > 0 ? redondear1NFL((compAtt.num / compAtt.den) * 100) : null;

  // ---- Carreras ---- (Fum: combina con la categoría "fumbles", separada en la API)
  const corrIntentos = sumarCampoNFL(entradas, "corrida", "total rushes");
  const corrYds = sumarCampoNFL(entradas, "corrida", "yards");
  const corrTD = sumarCampoNFL(entradas, "corrida", "rushing touch downs");
  const corrLarga = maximoCampoNFL(entradas, "corrida", "longest rush");
  const corrFum = sumarCampoNFL(entradas, "fumbles", "lost");
  const corrAvg = corrIntentos > 0 ? redondear1NFL(corrYds / corrIntentos) : null;

  // ---- Recepciones ---- (Fum: mismo dato de "fumbles" — un jugador tiene una sola línea de
  // fumbles por partido, no una para carrera y otra para recepción)
  const recTgt = sumarCampoNFL(entradas, "recepcion", "targets");
  const recRec = sumarCampoNFL(entradas, "recepcion", "total receptions");
  const recYds = sumarCampoNFL(entradas, "recepcion", "yards");
  const recTD = sumarCampoNFL(entradas, "recepcion", "receiving touch downs");
  const recLarga = maximoCampoNFL(entradas, "recepcion", "longest reception");
  const recFum = corrFum;

  // ---- Defensa ---- (Int: combina con la categoría "intercepciones", separada en la API)
  const defSacks = sumarCampoNFL(entradas, "defensa", "sacks");
  const defQbHits = sumarCampoNFL(entradas, "defensa", "qb hts");
  const defTackles = sumarCampoNFL(entradas, "defensa", "tackles");
  const defInt = sumarCampoNFL(entradas, "intercepciones", "total interceptions");
  const defPassDef = sumarCampoNFL(entradas, "defensa", "passes defended");
  const defFumForced = sumarCampoNFL(entradas, "defensa", "ff");

  // ---- Patadas ----
  const fg = sumarFraccionNFL(entradas, "patada", "field goals");
  const patLargo = maximoCampoNFL(entradas, "patada", "long");
  const patPuntos = sumarCampoNFL(entradas, "patada", "points");
  const patPct = fg.den > 0 ? redondear1NFL((fg.num / fg.den) * 100) : null;

  return {
    pases: { rating: pasRating, comp: compAtt.num, att: compAtt.den, pctComp: pasPctComp, yds: pasYds, td: pasTD, int: pasInt },
    carreras: { intentos: corrIntentos, yds: corrYds, avg: corrAvg, td: corrTD, larga: corrLarga, fum: corrFum },
    recepciones: { tgt: recTgt, rec: recRec, yds: recYds, td: recTD, larga: recLarga, fum: recFum },
    defensa: { sacks: defSacks, qbHits: defQbHits, tackles: defTackles, int: defInt, passDef: defPassDef, fumForced: defFumForced },
    patadas: { fgNum: fg.num, fgDen: fg.den, pct: patPct, largo: patLargo, puntos: patPuntos }
  };
}

// Misma idea que calcularStatsRosterJugadorNFL pero para UN solo partido (una entrada de
// jugador:{playerId}), para la ficha de jugador — "partido a partido". Una categoría
// devuelve null cuando el jugador no tuvo ninguna línea de esa categoría ESE partido (ej.
// un QB que no corrió), a diferencia del Roster donde 0 siempre es un total válido. Eso le
// permite al frontend distinguir "no participó en esta faceta este partido" (guiones) de
// "no jugó el partido" (fila aparte, resuelta por quien llama con la entrada ausente).
function calcularStatsUnPartidoNFL(entrada) {
  const compAttStr = statValorNFL(entrada, "pase", "comp att");
  let comp = null, att = null;
  if (typeof compAttStr === "string" && compAttStr.indexOf("/") !== -1) {
    const partes = compAttStr.split("/");
    comp = Number(partes[0]); att = Number(partes[1]);
  }
  const pasYds = numDeNFL(statValorNFL(entrada, "pase", "yards"));
  const pasTD = numDeNFL(statValorNFL(entrada, "pase", "passing touch downs"));
  const pasInt = numDeNFL(statValorNFL(entrada, "pase", "interceptions"));
  const pasRating = (att != null && att > 0) ? ratingNFL(comp || 0, att, pasYds || 0, pasTD || 0, pasInt || 0) : null;
  const pasPctComp = (att != null && att > 0 && comp != null) ? redondear1NFL((comp / att) * 100) : null;

  const corrIntentos = numDeNFL(statValorNFL(entrada, "corrida", "total rushes"));
  const corrYds = numDeNFL(statValorNFL(entrada, "corrida", "yards"));
  const corrTD = numDeNFL(statValorNFL(entrada, "corrida", "rushing touch downs"));
  const corrLarga = numDeNFL(statValorNFL(entrada, "corrida", "longest rush"));
  const fum = numDeNFL(statValorNFL(entrada, "fumbles", "lost"));
  const corrAvg = (corrIntentos != null && corrIntentos > 0 && corrYds != null) ? redondear1NFL(corrYds / corrIntentos) : null;

  const recTgt = numDeNFL(statValorNFL(entrada, "recepcion", "targets"));
  const recRec = numDeNFL(statValorNFL(entrada, "recepcion", "total receptions"));
  const recYds = numDeNFL(statValorNFL(entrada, "recepcion", "yards"));
  const recTD = numDeNFL(statValorNFL(entrada, "recepcion", "receiving touch downs"));
  const recLarga = numDeNFL(statValorNFL(entrada, "recepcion", "longest reception"));

  const defSacks = numDeNFL(statValorNFL(entrada, "defensa", "sacks"));
  const defQbHits = numDeNFL(statValorNFL(entrada, "defensa", "qb hts"));
  const defTackles = numDeNFL(statValorNFL(entrada, "defensa", "tackles"));
  const defInt = numDeNFL(statValorNFL(entrada, "intercepciones", "total interceptions"));
  const defPassDef = numDeNFL(statValorNFL(entrada, "defensa", "passes defended"));
  const defFumForced = numDeNFL(statValorNFL(entrada, "defensa", "ff"));

  const fgStr = statValorNFL(entrada, "patada", "field goals");
  let fgNum = null, fgDen = null;
  if (typeof fgStr === "string" && fgStr.indexOf("/") !== -1) {
    const partes = fgStr.split("/");
    fgNum = Number(partes[0]); fgDen = Number(partes[1]);
  }
  const patLargo = numDeNFL(statValorNFL(entrada, "patada", "long"));
  const patPuntos = numDeNFL(statValorNFL(entrada, "patada", "points"));
  const patPct = (fgDen != null && fgDen > 0 && fgNum != null) ? redondear1NFL((fgNum / fgDen) * 100) : null;

  return {
    pases: att != null ? { rating: pasRating, comp, att, pctComp: pasPctComp, yds: pasYds, td: pasTD, int: pasInt } : null,
    carreras: corrIntentos != null ? { intentos: corrIntentos, yds: corrYds, avg: corrAvg, td: corrTD, larga: corrLarga, fum } : null,
    recepciones: recTgt != null ? { tgt: recTgt, rec: recRec, yds: recYds, td: recTD, larga: recLarga, fum } : null,
    defensa: (defTackles != null || defSacks != null || defPassDef != null) ? { sacks: defSacks, qbHits: defQbHits, tackles: defTackles, int: defInt, passDef: defPassDef, fumForced: defFumForced } : null,
    patadas: fgDen != null ? { fgNum, fgDen, pct: patPct, largo: patLargo, puntos: patPuntos } : null
  };
}

// ---------- Validación de fotos de jugador (Roster + Jugadores) ----------
// Bug real detectado: para jugadores sin foto, la API americana no devuelve un link roto
// (404, dispararía el onerror del <img> en el cliente) sino un link que SÍ carga (200) pero
// muestra una imagen genérica de cámara con el texto "image not available" — el navegador
// nunca se entera de que "falló", así que el fallback de silueta del cliente no se activa.
// Un umbral de peso en bytes (probado primero) no funcionó: el placeholder no es liviano.
// Solución robusta y sin necesidad de conocer el placeholder de antemano: hashear el
// contenido real de cada foto. El placeholder es UN mismo archivo reusado para todos los
// jugadores sin foto, así que en cuanto dos jugadores distintos comparten el mismo hash,
// sabemos que es el genérico — y se corrige retroactivamente a cualquier otro jugador que ya
// hubiera quedado (mal) marcado como válido con ese mismo hash. El resultado se cachea en el
// perfil (jugador-perfil:{id}.fotoValidada/fotoHash) para no re-descargar en cada request.
async function hashBytesNFL(url) {
  try {
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const buf = Buffer.from(await resp.arrayBuffer());
    if (!buf.length) return null;
    return require("crypto").createHash("sha256").update(buf).digest("hex");
  } catch (e) {
    return null;
  }
}

const NFL_CLAVE_REGISTRO_FOTOS_HASH = "registro-fotos-hash-nfl";

// entradas: [{playerId, imagen}] (imagen puede repetirse/ser null, se filtra). Devuelve un
// Map playerId -> url válida o null. Reutiliza el resultado cacheado en el perfil cuando la
// URL no cambió desde la última validación; si cambió o nunca se validó, la pide de nuevo.
async function imagenesValidasNFL(store, entradas) {
  const { claveNflPerfilJugador } = require("./lib/nfl-historico");
  const unicos = [...new Map(entradas.filter(e => e.playerId && e.imagen).map(e => [e.playerId, e])).values()];
  const resultado = new Map();
  if (!unicos.length) return resultado;

  const perfiles = await Promise.all(unicos.map(e => store.get(claveNflPerfilJugador(e.playerId), { type: "json" }).catch(() => null)));
  const porValidar = [];
  unicos.forEach((e, i) => {
    const perfil = perfiles[i];
    // fotoHash sólo lo escribe la validación por hash (esta versión) — si falta, es una
    // validación vieja por umbral de peso (que no funcionaba bien) y se re-valida.
    if (perfil && perfil.imagen === e.imagen && typeof perfil.fotoValidada === "boolean" && typeof perfil.fotoHash === "string") {
      resultado.set(e.playerId, perfil.fotoValidada ? e.imagen : null);
    } else {
      porValidar.push({ playerId: e.playerId, imagen: e.imagen, perfil: perfil || { playerId: e.playerId } });
    }
  });
  if (!porValidar.length) return resultado;

  // 1) Descargar y hashear en paralelo — no toca estado compartido, es seguro concurrente.
  await Promise.all(porValidar.map(async (e) => { e.hash = await hashBytesNFL(e.imagen); }));

  // 2) Reconciliar contra el registro persistido de forma SECUENCIAL (sin await de por
  // medio), para que dos jugadores de esta misma tanda que comparten el mismo hash (ej. dos
  // suplentes sin foto en el mismo roster) se detecten entre sí sin pisarse.
  const registro = (await store.get(NFL_CLAVE_REGISTRO_FOTOS_HASH, { type: "json" }).catch(() => null)) || {};
  const gruposPorHash = new Map(); // hash -> Set(playerId), ya registrados + esta tanda
  porValidar.forEach(e => {
    if (!e.hash) return;
    const previos = registro[e.hash] || [];
    const set = gruposPorHash.get(e.hash) || new Set(previos);
    set.add(e.playerId);
    gruposPorHash.set(e.hash, set);
  });

  const perfilesACorregirFueraDeTanda = new Set();
  porValidar.forEach(e => {
    if (!e.hash) {
      resultado.set(e.playerId, null);
      e.perfil.imagen = e.imagen; e.perfil.fotoValidada = false;
      return;
    }
    const grupo = gruposPorHash.get(e.hash);
    const compartida = grupo.size > 1;
    resultado.set(e.playerId, compartida ? null : e.imagen);
    e.perfil.imagen = e.imagen;
    e.perfil.fotoValidada = !compartida;
    e.perfil.fotoHash = e.hash;
    registro[e.hash] = [...grupo];
    if (compartida) {
      grupo.forEach(id => { if (id !== e.playerId && !porValidar.some(x => x.playerId === id)) perfilesACorregirFueraDeTanda.add(id); });
    }
  });

  const tareas = [store.setJSON(NFL_CLAVE_REGISTRO_FOTOS_HASH, registro).catch(() => {})];
  tareas.push(...porValidar.map(e => store.setJSON(claveNflPerfilJugador(e.playerId), e.perfil).catch(() => {})));

  if (perfilesACorregirFueraDeTanda.size) {
    const idsCorregir = [...perfilesACorregirFueraDeTanda];
    const perfilesViejos = await Promise.all(idsCorregir.map(id => store.get(claveNflPerfilJugador(id), { type: "json" }).catch(() => null)));
    idsCorregir.forEach((id, i) => {
      const p = perfilesViejos[i];
      if (p) { p.fotoValidada = false; tareas.push(store.setJSON(claveNflPerfilJugador(id), p).catch(() => {})); }
    });
  }
  await Promise.all(tareas);

  return resultado;
}

// ---------- Pestaña Jugadores nueva (americano-jugadores) ----------
// Estadísticas de un jugador en un partido, de la forma de /games/statistics/players.
function statsJugadorAmericano(grupos) {
  const s = { cmp: 0, att: 0, pyd: 0, ptd: 0, int: 0, car: 0, ryd: 0, rtd: 0, tgt: null, rec: 0, recyd: 0, rectd: 0 };
  const v = (st, n) => { const x = (st || []).find(z => z.name === n); return x ? numDeNFL(x.value) : null; };
  grupos.forEach(({ name, statistics: st }) => {
    if (name === "Passing") {
      const ca = (st.find(z => z.name === "comp att") || {}).value;
      if (typeof ca === "string" && ca.includes("/")) { const [a, b] = ca.split("/").map(Number); s.cmp = a || 0; s.att = b || 0; }
      s.pyd = v(st, "yards") || 0; s.ptd = v(st, "passing touch downs") || 0; s.int = v(st, "interceptions") || 0;
    } else if (name === "Rushing") {
      s.car = v(st, "total rushes") || 0; s.ryd = v(st, "yards") || 0; s.rtd = v(st, "rushing touch downs") || 0;
    } else if (name === "Receiving") {
      s.tgt = v(st, "targets"); s.rec = v(st, "total receptions") || 0; s.recyd = v(st, "yards") || 0; s.rectd = v(st, "receiving touch downs") || 0;
    }
  });
  return s;
}
// Jugadores de ataque de un lado de un partido: Map(playerId -> {nombre, foto, s}).
function ataqueDeLado(lado) {
  const m = new Map();
  ((lado && lado.groups) || []).forEach(g => {
    if (!["Passing", "Rushing", "Receiving"].includes(g.name)) return;
    (g.players || []).forEach(p => {
      if (!p.player || !p.player.id) return;
      const x = m.get(p.player.id) || { nombre: p.player.name, foto: p.player.image || null, grupos: [] };
      x.grupos.push({ name: g.name, statistics: p.statistics || [] });
      m.set(p.player.id, x);
    });
  });
  m.forEach(x => { x.s = statsJugadorAmericano(x.grupos); delete x.grupos; });
  return m;
}
const POS_AMERICANO = { QB: "QB", RB: "RB", HB: "RB", FB: "RB", WR: "WR", TE: "TE" };
const posInferida = s => s.att >= 5 ? "QB" : s.car > s.rec ? "RB" : "WR";

// 28/12/2026 (Daniel): Roster de un equipo de NCAA (fútbol americano). La base universitaria es liviana (sin
// índices por jugador), así que se arma leyendo los partidos guardados de ese equipo en la temporada (unos 12-15): mismo
// formato que el de la NFL ({season, jugadores, partidosEquipo}). null si el equipo no está en esa base.
async function rosterNcaaDesdePartidos(teamId, season, caerAnterior) {
  const { claveNflIndiceEquipo, claveNflPartido, extraerLineasJugadores } = require("./lib/nfl-historico");
  const store = getStore("ncaa-historico");
  const indice = (await store.get(claveNflIndiceEquipo(teamId), { type: "json" }).catch(() => null)) || [];
  if (!indice.length) return null;
  let deTemp = indice.filter(e => Number(e.season) === season);
  if (!deTemp.length && caerAnterior) { season = season - 1; deTemp = indice.filter(e => Number(e.season) === season); }
  if (!deTemp.length) return { season, jugadores: [], partidosEquipo: [] };
  deTemp.sort((x, y) => new Date(x.fecha) - new Date(y.fecha));
  const [partidos, posEq, ids] = await Promise.all([
    Promise.all(deTemp.map(e => store.get(claveNflPartido(e.gameId), { type: "json" }).catch(() => null))),
    store.get(`pos-eq:${teamId}:${season}`, { type: "json" }).catch(() => null),
    require("./lib/nfl-fuente").leerIdsNcaa().catch(() => null)
  ]);
  const porJugador = new Map();
  partidos.forEach((p, i) => {
    if (!p) return;
    const e = deTemp[i];
    extraerLineasJugadores(p.estadisticasJugadores).forEach(l => {
      if (Number(l.teamId) !== Number(teamId)) return;
      const j = porJugador.get(l.playerId) || { nombre: l.nombre, entradas: [] };
      j.entradas.push({ gameId: e.gameId, fecha: e.fecha, season, teamId, oponenteId: e.oponenteId, esLocal: e.esLocal, estadisticas: l.estadisticas });
      porJugador.set(l.playerId, j);
    });
  });
  const posDe = (posEq && posEq.p) || {};
  const espnDe = ids && ids.j ? Object.fromEntries(Object.entries(ids.j).map(([esp, app]) => [app, esp])) : {};
  const foto = id => { const esp = id >= 2e9 ? id - 2e9 : espnDe[id]; return esp ? `https://a.espncdn.com/i/headshots/college-football/players/full/${esp}.png` : null; };
  const jugadores = [...porJugador.entries()].map(([playerId, j]) => ({
    playerId, nombre: j.nombre || null, imagen: foto(Number(playerId)), posicion: posDe[playerId] || null,
    ...calcularStatsRosterJugadorNFL(j.entradas),
    porPartido: j.entradas.map(e => ({ gameId: e.gameId, v: valoresPartidoNFL(e) }))
  })).filter(j => j.nombre);
  const partidosEquipo = deTemp.map((e, i) => {
    const t = partidos[i] && partidos[i].teams, rival = t ? (Number(t.home.id) === Number(teamId) ? t.away : t.home) : null;
    return { gameId: e.gameId, fecha: e.fecha, week: e.week, oponenteId: e.oponenteId, esLocal: e.esLocal, oponenteLogo: rival && rival.logo || null };
  });
  return { season, jugadores, partidosEquipo, liga: "ncaa" };
}

async function ladoJugadoresAmericano(store, liga, teamId, vigente) {
  const { claveNflIndiceEquipo, claveNflPartido, claveNflPerfilJugador } = require("./lib/nfl-historico");
  const indice = ((await store.get(claveNflIndiceEquipo(teamId), { type: "json" }).catch(() => null)) || [])
    .filter(e => Number(e.season) >= vigente - 1).sort((a, b) => new Date(b.fecha) - new Date(a.fecha)).slice(0, 16);
  const partidos = (await Promise.all(indice.map(e => store.get(claveNflPartido(e.gameId), { type: "json" }).catch(() => null)))).filter(p => p && p.teams);
  if (!partidos.length) return { partidos: 0, jugadores: [], defensa: [] };

  // Cada partido: el propio ataque y el del rival (lo que permitió la defensa).
  const filas = partidos.map(p => {
    const local = Number(p.teams.home.id) === teamId, rival = local ? p.teams.away : p.teams.home;
    const lados = p.estadisticasJugadores || [], de = id => lados.find(x => x.team && Number(x.team.id) === Number(id));
    return { g: p.game.id, f: new Date(p.game.date.timestamp * 1000).toISOString(), season: Number(p.league.season), rival, propio: ataqueDeLado(de(teamId)), contra: ataqueDeLado(de(rival.id)), conDatos: lados.length > 0 };
  }).filter(x => x.conDatos);

  // Posiciones: NFL del perfil de cada jugador; NCAA del plantel de cada equipo y temporada.
  const pos = new Map();
  if (liga === 2) {
    const pares = new Set();
    filas.forEach(x => { pares.add(`${teamId}:${x.season}`); pares.add(`${x.rival.id}:${x.season}`); });
    const leidos = await Promise.all([...pares].map(k => store.get(`pos-eq:${k}`, { type: "json" }).catch(() => null)));
    leidos.forEach(l => l && Object.entries(l.p).forEach(([id, p]) => pos.set(Number(id), p)));
  } else {
    const ids = [...new Set(filas.flatMap(x => [...x.propio.keys(), ...x.contra.keys()]))];
    const perfiles = await Promise.all(ids.map(id => store.get(claveNflPerfilJugador(id), { type: "json" }).catch(() => null)));
    ids.forEach((id, i) => { if (perfiles[i] && perfiles[i].posicion) pos.set(id, perfiles[i].posicion); });
  }
  let inferidas = 0;
  // Sin posición conocida (o "ATH"), se deduce de lo que hizo; una posición de defensa o especialista
  // (un pase de truco del pateador, por ejemplo) no entra.
  const posDe = (id, s) => { const c = pos.get(Number(id)); if (POS_AMERICANO[c]) return POS_AMERICANO[c]; if (c && c !== "ATH") return null; inferidas++; return posInferida(s); };
  const fila = (x, s) => ({ g: x.g, f: x.f, r: x.rival.logo || null, rn: x.rival.name, s });

  // Ataque propio: últimos 10 partidos que jugó cada uno (del más viejo al más nuevo).
  const jug = new Map();
  filas.forEach(x => x.propio.forEach((d, id) => {
    const j = jug.get(id) || { id, nombre: d.nombre, foto: d.foto, partidos: [], posVotos: {} };
    if (j.partidos.length < 10) j.partidos.push(fila(x, d.s));
    const p = posDe(id, d.s); if (p) j.posVotos[p] = (j.posVotos[p] || 0) + 1;
    jug.set(id, j);
  }));
  // El orden del puesto (QB1, WR2…) sale de los últimos 6 partidos del equipo: refleja a los titulares de hoy.
  const recientes = new Set(filas.slice(0, 6).map(x => x.g));
  const uso = { QB: s => s.att, RB: s => s.car, WR: s => s.recyd, TE: s => s.recyd };
  let lista = [...jug.values()].map(j => {
    j.pos = Object.entries(j.posVotos).sort((a, b) => b[1] - a[1]).map(e => e[0])[0] || null;
    delete j.posVotos;
    const enRecientes = j.partidos.filter(p => recientes.has(p.g));
    j._uso = j.pos ? enRecientes.reduce((a, p) => a + uso[j.pos](p.s), 0) : 0;
    j._jugados = enRecientes.length;
    j.partidos.reverse();
    return j;
  }).filter(j => j.pos && j._jugados >= 1 && j._uso > 0);
  const TOPE = { QB: 1, RB: 2, WR: 4, TE: 2 };
  ["QB", "RB", "WR", "TE"].forEach(p => lista.filter(j => j.pos === p).sort((a, b) => b._uso - a._uso).forEach((j, i) => { j.rk = i + 1; }));
  lista = lista.filter(j => j.rk <= TOPE[j.pos]);
  const peso = j => j.pos === "QB" ? 1e9 : j.partidos.reduce((a, p) => a + p.s.ryd + p.s.recyd, 0) / j.partidos.length;
  lista.sort((a, b) => peso(b) - peso(a)).forEach(j => { delete j._uso; delete j._jugados; });
  // Fotos: NFL, las ya validadas (la API paga devuelve un cartel "sin imagen"); NCAA, la de ESPN.
  if (liga === 1) {
    const ok = await imagenesValidasNFL(store, lista.map(j => ({ playerId: j.id, imagen: j.foto }))).catch(() => new Map());
    lista.forEach(j => { j.foto = ok.get(j.id) || null; });
  } else {
    const ids = await require("./lib/nfl-fuente").leerIdsNcaa().catch(() => null);
    const espnDe = ids ? Object.fromEntries(Object.entries(ids.j).map(([e, a]) => [a, e])) : {};
    lista.forEach(j => { const e = j.id >= 2e9 ? j.id - 2e9 : espnDe[j.id]; j.foto = e ? `https://a.espncdn.com/i/headshots/college-football/players/full/${e}.png` : null; });
  }

  // Defensa: sus últimos 10 partidos, con el ataque del rival agrupado por posición.
  const defensa = filas.slice(0, 10).reverse().map(x => {
    const porPos = { QB: [], RB: [], WR: [], TE: [] };
    x.contra.forEach((d, id) => { const p = posDe(id, d.s); if (porPos[p]) porPos[p].push(d.s); });
    return { ...fila(x, null), pos: porPos };
  });
  return { partidos: filas.length, jugadores: lista, defensa, inferidas };
}

// ---------- Pestaña "Jugadores" (matchup QB/RB/WR vs defensa rival) ----------
// Relee los propios partidos:{gameId} YA GUARDADOS de UN equipo (su propio índice
// equipo:{teamId}, típicamente ≤ 17 partidos en temporada regular+playoffs) y saca, de la
// MISMA lectura, dos cosas a la vez:
//  - ofensiva: el líder de temporada en Pases/Carreras/Recepciones de ESE equipo (elegido por
//    volumen: intentos de pase, yardas de carrera, yardas de recepción), con sus stats por
//    partido y su historial partido a partido (para "Rivales de referencia").
//  - defensa: cuánto le vinieron permitiendo por partido al equipo RIVAL en esas mismas 3
//    categorías (yardas de pase permitidas, yardas de carrera permitidas A RBs, yardas de
//    recepción permitidas A WRs — filtrado por posición real del jugador rival, no un total
//    de equipo), con su propio historial partido a partido.
// No llama a la API en vivo — todo sale de partido:{gameId}, que guarda estadisticasJugadores
// COMPLETO sin recortar (fusionarPartido, lib/nfl-historico.js).
async function calcularPerfilEquipoNFL(store, teamId, season) {
  const { claveNflIndiceEquipo, claveNflPartido, claveNflPerfilJugador } = require("./lib/nfl-historico");

  let indiceEquipo = (await store.get(claveNflIndiceEquipo(teamId), { type: "json" }).catch(() => null)) || [];
  let juegos = indiceEquipo.filter(e => Number(e.season) === season);
  // Recién arrancada la temporada actual, sin partidos todavía: caemos a la anterior, mismo
  // criterio que ya usan team-last-americano y action=nfl-roster.
  let seasonUsada = season;
  if (!juegos.length) {
    seasonUsada = season - 1;
    juegos = indiceEquipo.filter(e => Number(e.season) === seasonUsada);
  }
  if (!juegos.length) return { numGames: 0, ofensiva: {}, defensa: {} };

  const partidos = await Promise.all(juegos.map(j => store.get(claveNflPartido(j.gameId), { type: "json" }).catch(() => null)));

  // ---- Pasada 1: acumular ofensiva propia (por jugador) y datos crudos del lado defensivo
  // (por partido), juntando de paso qué playerIds rivales aparecen en Rushing/Receiving para
  // resolverles la posición después (en un solo lote, no partido por partido). ----
  const ofensivaPorJugador = new Map(); // playerId -> {nombre, imagen, pase:[], corrida:[], recepcion:[]}
  const partidosDefensivos = []; // { fecha, oponenteNombre, passYds, rushGroup:[{playerId,yards}], recGroup:[{playerId,yards}] }
  const playerIdsRivalesAResolver = new Set();

  partidos.forEach(partido => {
    if (!partido || !partido.teams) return;
    const homeId = partido.teams.home && partido.teams.home.id;
    const awayId = partido.teams.away && partido.teams.away.id;
    const esLocal = Number(homeId) === Number(teamId);
    const oponenteId = esLocal ? awayId : homeId;
    const oponenteEquipo = esLocal ? partido.teams.away : partido.teams.home;
    const oponenteNombre = (oponenteEquipo && oponenteEquipo.name) || `Equipo ${oponenteId}`;
    const oponenteLogo = (oponenteEquipo && oponenteEquipo.logo) || null;
    const fecha = partido.game && partido.game.date && partido.game.date.timestamp ? new Date(partido.game.date.timestamp * 1000).toISOString() : null;

    const ladoPropio = (partido.estadisticasJugadores || []).find(g => g.team && Number(g.team.id) === Number(teamId));
    const ladoRival = (partido.estadisticasJugadores || []).find(g => g.team && Number(g.team.id) === Number(oponenteId));

    // Ofensiva propia
    (ladoPropio ? ladoPropio.groups || [] : []).forEach(grupo => {
      (grupo.players || []).forEach(p => {
        const playerId = p.player && p.player.id;
        if (!playerId) return;
        if (!ofensivaPorJugador.has(playerId)) {
          ofensivaPorJugador.set(playerId, { nombre: p.player.name, imagen: p.player.image || null, pase: [], corrida: [], recepcion: [] });
        }
        const jug = ofensivaPorJugador.get(playerId);
        const st = nombre => { const s = (p.statistics || []).find(x => x.name === nombre); return s ? numDeNFL(s.value) : null; };
        if (grupo.name === 'Passing') {
          const compAttStr = (p.statistics || []).find(x => x.name === 'comp att');
          let att = null;
          if (compAttStr && typeof compAttStr.value === 'string' && compAttStr.value.indexOf('/') !== -1) att = Number(compAttStr.value.split('/')[1]) || 0;
          jug.pase.push({ fecha, oponenteNombre, oponenteId, oponenteLogo, att: att || 0, yds: st('yards') || 0, td: st('passing touch downs') || 0, int: st('interceptions') || 0 });
        } else if (grupo.name === 'Rushing') {
          jug.corrida.push({ fecha, oponenteNombre, oponenteId, oponenteLogo, intentos: st('total rushes') || 0, yds: st('yards') || 0, larga: st('longest rush'), td: st('rushing touch downs') || 0 });
        } else if (grupo.name === 'Receiving') {
          jug.recepcion.push({ fecha, oponenteNombre, oponenteId, oponenteLogo, tgt: st('targets') || 0, rec: st('total receptions') || 0, yds: st('yards') || 0, td: st('receiving touch downs') || 0 });
        }
      });
    });

    // Defensa: qué le permitió el equipo a ESTE rival puntual. Ojo: acá NO sumamos las
    // yardas de TODOS los corredores/receptores rivales del partido — eso mezclaría al RB1 con
    // el RB de reemplazo, o al WR1 con el WR3, e infla artificialmente lo "permitido" comparado
    // contra un único jugador. Nos quedamos con el máximo individual de esa posición en ese
    // partido (ej. si Chase hizo 100 y Higgins 80, la defensa "permitió" 100 a un WR ese día),
    // que es lo que después se promedia partido a partido para el número de matchup.
    const passList = [];
    const rushGroup = [], recGroup = [];
    (ladoRival ? ladoRival.groups || [] : []).forEach(grupo => {
      (grupo.players || []).forEach(p => {
        const playerId = p.player && p.player.id;
        const nombreJugador = p.player && p.player.name;
        const st = nombre => { const s = (p.statistics || []).find(x => x.name === nombre); return s ? numDeNFL(s.value) : null; };
        if (grupo.name === 'Passing') {
          passList.push({ playerId, nombre: nombreJugador, yards: st('yards') || 0 });
        } else if (grupo.name === 'Rushing' && playerId) {
          playerIdsRivalesAResolver.add(playerId);
          rushGroup.push({ playerId, nombre: nombreJugador, yards: st('yards') || 0 });
        } else if (grupo.name === 'Receiving' && playerId) {
          playerIdsRivalesAResolver.add(playerId);
          recGroup.push({ playerId, nombre: nombreJugador, yards: st('yards') || 0 });
        }
      });
    });
    partidosDefensivos.push({ fecha, oponenteNombre, oponenteId, oponenteLogo, passList, rushGroup, recGroup });
  });

  // ---- Resolver posiciones de los rivales vistos (un solo lote de lecturas) ----
  const idsRivales = [...playerIdsRivalesAResolver];
  const perfilesRivales = await Promise.all(idsRivales.map(id => store.get(claveNflPerfilJugador(id), { type: "json" }).catch(() => null)));
  const posicionPorId = new Map(idsRivales.map((id, i) => [id, (perfilesRivales[i] && perfilesRivales[i].posicion) || null]));

  // El jugador rival puntual con más yardas de una lista, o null si la lista está vacía —
  // así el frontend puede mostrar "a quién" le permitió esas yardas la defensa, no sólo el
  // número.
  const masProductivo = lista => lista.reduce((max, r) => (!max || r.yards > max.yards) ? r : max, null);

  // ---- Pasada 2: con las posiciones ya resueltas, quedarnos con el máximo individual permitido
  // por partido (filtrado por posición para carrera/recepción) y armar los historiales "vs
  // rivales". ----
  let passTotal = 0, rushTotal = 0, recTotal = 0;
  const passRefs = [], rushRefs = [], recRefs = [];
  partidosDefensivos.forEach(pd => {
    const mejorPasador = masProductivo(pd.passList);
    const passMax = mejorPasador ? mejorPasador.yards : 0;
    passTotal += passMax;
    passRefs.push({ opp: pd.oponenteNombre, oppId: pd.oponenteId, oppLogo: pd.oponenteLogo, jugadorRival: mejorPasador ? mejorPasador.nombre : null, val: passMax, fecha: pd.fecha });

    const mejorCorredor = masProductivo(pd.rushGroup.filter(r => posicionPorId.get(r.playerId) === 'RB'));
    const rushMaxRB = mejorCorredor ? mejorCorredor.yards : 0;
    rushTotal += rushMaxRB;
    rushRefs.push({ opp: pd.oponenteNombre, oppId: pd.oponenteId, oppLogo: pd.oponenteLogo, jugadorRival: mejorCorredor ? mejorCorredor.nombre : null, val: rushMaxRB, fecha: pd.fecha });

    const mejorReceptor = masProductivo(pd.recGroup.filter(r => posicionPorId.get(r.playerId) === 'WR'));
    const recMaxWR = mejorReceptor ? mejorReceptor.yards : 0;
    recTotal += recMaxWR;
    recRefs.push({ opp: pd.oponenteNombre, oppId: pd.oponenteId, oppLogo: pd.oponenteLogo, jugadorRival: mejorReceptor ? mejorReceptor.nombre : null, val: recMaxWR, fecha: pd.fecha });
  });

  const numGames = partidos.filter(Boolean).length || 1;
  const ordenFechaDesc = (a, b) => new Date(b.fecha) - new Date(a.fecha);
  [passRefs, rushRefs, recRefs].forEach(l => l.sort(ordenFechaDesc));

  // ---- Elegir QB/RB/WR titular por volumen de temporada y armar sus stats por partido ----
  let qb = null, rb = null, wr = null;
  ofensivaPorJugador.forEach((jug, playerId) => {
    const attTotal = jug.pase.reduce((a, g) => a + g.att, 0);
    if (attTotal > 0 && (!qb || attTotal > qb._attTotal)) qb = { playerId, jug, _attTotal: attTotal };
    const corrYdsTotal = jug.corrida.reduce((a, g) => a + g.yds, 0);
    if (corrYdsTotal > 0 && (!rb || corrYdsTotal > rb._ydsTotal)) rb = { playerId, jug, _ydsTotal: corrYdsTotal };
    const recYdsTotal = jug.recepcion.reduce((a, g) => a + g.yds, 0);
    if (recYdsTotal > 0 && (!wr || recYdsTotal > wr._ydsTotal)) wr = { playerId, jug, _ydsTotal: recYdsTotal };
  });

  // Mismo bug de fotos que en el Roster (ver imagenesValidasNFL): se valida una vez y se
  // cachea en el perfil, así que sólo paga el costo de red la primera vez por jugador.
  const seleccionParaImagen = [qb, rb, wr].filter(Boolean).map(s => ({ playerId: s.playerId, imagen: s.jug.imagen }));
  const imagenesValidadas = await imagenesValidasNFL(store, seleccionParaImagen);

  function armarBloqueQB(sel) {
    if (!sel) return null;
    const juegos = sel.jug.pase;
    const n = juegos.length || 1;
    const att = juegos.reduce((a, g) => a + g.att, 0), yds = juegos.reduce((a, g) => a + g.yds, 0);
    const td = juegos.reduce((a, g) => a + g.td, 0), int = juegos.reduce((a, g) => a + g.int, 0);
    return {
      player: { playerId: sel.playerId, nombre: sel.jug.nombre, imagen: imagenesValidadas.get(sel.playerId) || null, pos: 'QB' },
      statCols: [
        { label: 'Att/G', value: redondear1NFL(att / n) },
        { label: 'Yds/G', value: Math.round(yds / n), highlight: true },
        { label: 'TD/G', value: redondear1NFL(td / n) },
        { label: 'Int/G', value: redondear1NFL(int / n) }
      ],
      playerValue: Math.round(yds / n),
      playerUnit: 'Pass Yds/G',
      playerRefs: juegos.slice().sort(ordenFechaDesc).map(g => ({ opp: g.oponenteNombre, oppId: g.oponenteId, oppLogo: g.oponenteLogo, val: g.yds, fecha: g.fecha }))
    };
  }
  function armarBloqueRB(sel) {
    if (!sel) return null;
    const juegos = sel.jug.corrida;
    const n = juegos.length || 1;
    const intentos = juegos.reduce((a, g) => a + g.intentos, 0), yds = juegos.reduce((a, g) => a + g.yds, 0);
    const td = juegos.reduce((a, g) => a + g.td, 0);
    const larga = juegos.reduce((max, g) => (g.larga !== null && g.larga !== undefined && (max === null || g.larga > max)) ? g.larga : max, null);
    return {
      player: { playerId: sel.playerId, nombre: sel.jug.nombre, imagen: imagenesValidadas.get(sel.playerId) || null, pos: 'RB' },
      statCols: [
        { label: 'Carreras/G', value: redondear1NFL(intentos / n) },
        { label: 'Yds/G', value: Math.round(yds / n), highlight: true },
        { label: '+Larga', value: larga === null ? '-' : larga },
        { label: 'TD', value: td }
      ],
      playerValue: Math.round(yds / n),
      playerUnit: 'Rush Yds/G',
      playerRefs: juegos.slice().sort(ordenFechaDesc).map(g => ({ opp: g.oponenteNombre, oppId: g.oponenteId, oppLogo: g.oponenteLogo, val: g.yds, fecha: g.fecha }))
    };
  }
  function armarBloqueWR(sel) {
    if (!sel) return null;
    const juegos = sel.jug.recepcion;
    const n = juegos.length || 1;
    const tgt = juegos.reduce((a, g) => a + g.tgt, 0), rec = juegos.reduce((a, g) => a + g.rec, 0);
    const yds = juegos.reduce((a, g) => a + g.yds, 0), td = juegos.reduce((a, g) => a + g.td, 0);
    return {
      player: { playerId: sel.playerId, nombre: sel.jug.nombre, imagen: imagenesValidadas.get(sel.playerId) || null, pos: 'WR' },
      statCols: [
        { label: 'Rec/G', value: redondear1NFL(rec / n) },
        { label: 'Tgt/G', value: redondear1NFL(tgt / n) },
        { label: 'Yds/G', value: Math.round(yds / n), highlight: true },
        { label: 'TD/G', value: redondear1NFL(td / n) }
      ],
      playerValue: Math.round(yds / n),
      playerUnit: 'Rec Yds/G',
      playerRefs: juegos.slice().sort(ordenFechaDesc).map(g => ({ opp: g.oponenteNombre, oppId: g.oponenteId, oppLogo: g.oponenteLogo, val: g.yds, fecha: g.fecha }))
    };
  }

  return {
    numGames,
    season: seasonUsada,
    ofensiva: { qb: armarBloqueQB(qb), rb: armarBloqueRB(rb), wr: armarBloqueWR(wr) },
    defensa: {
      passYdsAllowedPerGame: Math.round(passTotal / numGames), passRefs,
      rushYdsAllowedPerGame: Math.round(rushTotal / numGames), rushRefs,
      recYdsAllowedPerGame: Math.round(recTotal / numGames), recRefs
    }
  };
}

// Combina la ofensiva de UN equipo con la defensa del OTRO — arma los 3 bloques QB/RB/WR tal
// como los consume la pestaña "Jugadores" del frontend.
function armarLadoMatchupNFL(propio, rival) {
  function combinar(bloqueOfensivo, defTeamLabel, defValue, defUnit, defRefs) {
    if (!bloqueOfensivo) return null;
    return {
      player: bloqueOfensivo.player,
      statCols: bloqueOfensivo.statCols,
      matchup: { playerValue: bloqueOfensivo.playerValue, playerUnit: bloqueOfensivo.playerUnit, defTeam: defTeamLabel, defValue, defUnit },
      playerRefs: bloqueOfensivo.playerRefs,
      defRefs
    };
  }
  return {
    numGames: propio.numGames, season: propio.season,
    qb: combinar(propio.ofensiva.qb, 'Defensa rival', rival.defensa.passYdsAllowedPerGame, 'Pass Yds Allowed/G', rival.defensa.passRefs),
    rb: combinar(propio.ofensiva.rb, 'Defensa rival', rival.defensa.rushYdsAllowedPerGame, 'Rush Yds Allowed/G', rival.defensa.rushRefs),
    wr: combinar(propio.ofensiva.wr, 'Defensa rival', rival.defensa.recYdsAllowedPerGame, 'WR Rec Yds Allowed/G', rival.defensa.recRefs)
  };
}

function extraerErrores(data) {
  const erroresAPI = [];
  if (data && data.errors) {
    if (Array.isArray(data.errors) && data.errors.length) erroresAPI.push(...data.errors);
    else if (typeof data.errors === 'object' && Object.keys(data.errors).length) erroresAPI.push(...Object.values(data.errors));
  }
  return erroresAPI;
}

function respond(statusCode, bodyObj) {
  // Codificamos el body explícitamente en base64 — sin esto, texto con tildes/ñ podía
  // llegar corrompido al navegador (ej. "Rodríguez" mostrado como "RodrÃ­guez"), un bug
  // conocido de las funciones estilo Lambda cuando el body va como texto plano sin
  // marcar isBase64Encoded: algún punto intermedio interpreta los bytes UTF-8 como
  // Latin-1. Codificar a mano fuerza a que los bytes lleguen intactos.
  const bodyStr = JSON.stringify(bodyObj);
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    },
    body: Buffer.from(bodyStr, "utf-8").toString("base64"),
    isBase64Encoded: true
  };
}
