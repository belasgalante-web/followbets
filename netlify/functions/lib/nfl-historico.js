// Helpers compartidos para la base histórica de fútbol americano (NFL) — guarda el
// partido COMPLETO (juego + estadísticas de equipo + estadísticas de jugador + eventos)
// tal cual lo devuelve la API, y mantiene índices livianos por equipo, por jugador y por
// temporada para no tener que releer todo el store por cada consulta. Ver el documento
// de diseño "NFL — Base de datos de partidos y jugadores" para el esquema completo:
// https://claude.ai/artifact/6JU5rS7riWLPwQrGMQbJz8
//
// Store separado de "nfl-partidos" (el caché de partes sueltas que ya usa football.js
// para la ficha en vivo) — este módulo es la base histórica propiamente dicha, pensada
// para consultarse con profundidad (Ranks, Predictor, H2H) y no solo para mostrar un
// partido puntual.

const LIGA_NFL = 1;
// Temporadas NFL: desde 2022 hasta la VIGENTE, calculada sola (la NFL nombra la temporada
// por el año en que arranca, en septiembre; enero/febrero siguen siendo la temporada
// anterior). Antes era una lista fija hasta 2026: al llegar la 2027 había que acordarse de
// agregarla a mano.
function temporadaNflVigente() {
  const hoy = new Date();
  return hoy.getUTCMonth() >= 7 ? hoy.getUTCFullYear() : hoy.getUTCFullYear() - 1; // agosto en adelante = temporada nueva
}
const TEMPORADAS_OBJETIVO = [];
for (let t = 2022; t <= temporadaNflVigente(); t++) TEMPORADAS_OBJETIVO.push(t);

// Mismo criterio que ya usa football.js (team-last-americano/team-next-americano) para
// decidir si un partido ya terminó.
const STATUS_FINALIZADOS_AMERICANO = ["FT", "AOT"];

// Confirmado con datos reales (diagnostico-nfl-todos-los-endpoints y el propio backfill):
// game.stage viene como "Pre Season", "Regular Season" o "Post Season". El alcance del
// documento de diseño es solo temporada regular + playoffs — la pretemporada queda afuera
// a propósito (no es representativa del rendimiento real de cara a los mercados).
const ETAPAS_OBJETIVO = ["Regular Season", "Post Season"];

function claveNflPartido(gameId) {
  return `partido:${gameId}`;
}
function claveNflIndiceEquipo(teamId) {
  return `equipo:${teamId}`;
}
function claveNflIndiceJugador(playerId) {
  return `jugador:${playerId}`;
}
// Lista de playerIds que jugaron para este equipo, por temporada — hace falta para armar
// el Roster (5 botones de grupo de estadísticas) sin escanear TODOS los jugador-perfil:
// guardados cada vez que se abre un equipo. Se mantiene junto con los demás índices en
// guardarLotePartidosNFL, a partir de las mismas líneas de jugador que ya se procesan ahí.
function claveNflIndiceEquipoJugadores(teamId) {
  return `equipo-jugadores:${teamId}`;
}
function claveNflPerfilJugador(playerId) {
  return `jugador-perfil:${playerId}`;
}
function claveNflIndiceTemporada(season) {
  return `liga-temporada:${season}`;
}
function claveColaRevisionNFL() {
  return "cola-revision-nfl";
}
// Índice liviano para el buscador global de la app (un solo blob, se lee entero en cada
// búsqueda) — una entrada por jugador con lo mínimo para mostrar un resultado: nombre,
// posición (si ya se conoce por un roster-scan) y equipo/escudo de su partido MÁS
// RECIENTE procesado (se pisa solo, así sigue al día si cambia de equipo). A diferencia
// de jugador-perfil:{id} (un blob por jugador), esto es UNA sola lista porque hace falta
// recorrerla entera para matchear texto libre — el mismo motivo por el que arbitros-buscar
// usa un mapeo en memoria en vez de leer árbitro por árbitro.
function claveNflIndiceBusquedaJugadores() {
  return "indice-busqueda-jugadores";
}

// Cola de partidos/partes que la API no devolvió aún después de agotar los reintentos —
// se guarda para investigar y reprocesar después, en vez de guardar el partido incompleto
// para siempre sin dejar rastro. Una entrada por (gameId, parte); si ya existía, se
// actualiza el error y se suma un intento en vez de duplicarla.
async function agregarAColaRevisionNFL(store, entradas) {
  if (!entradas || !entradas.length) return;
  let cola = (await store.get(claveColaRevisionNFL(), { type: "json" }).catch(() => null)) || [];
  const ahora = new Date().toISOString();
  entradas.forEach(nueva => {
    const idx = cola.findIndex(e => e.gameId === nueva.gameId && e.parte === nueva.parte);
    if (idx === -1) cola.push({ ...nueva, intentos: 1, primeraVez: ahora, ultimaVez: ahora });
    else cola[idx] = { ...cola[idx], error: nueva.error, intentos: cola[idx].intentos + 1, ultimaVez: ahora };
  });
  await store.setJSON(claveColaRevisionNFL(), cola);
}

// Saca de la cola las entradas (gameId, parte) que se lograron recuperar.
async function quitarDeColaRevisionNFL(store, resueltos) {
  if (!resueltos || !resueltos.length) return;
  let cola = (await store.get(claveColaRevisionNFL(), { type: "json" }).catch(() => null)) || [];
  const sigueFallando = cola.filter(e => !resueltos.some(r => r.gameId === e.gameId && r.parte === e.parte));
  await store.setJSON(claveColaRevisionNFL(), sigueFallando);
}

// Nombres de categoría tal como los devuelve /games/statistics/players (grupo.name),
// mapeados a la clave en español que usamos en el esquema de jugador:{playerId}.
// Confirmado con datos reales (diagnostico-nfl-campos-jugador, sobre 786 partidos): el array
// de groups trae, entre otros, Passing/Rushing/Receiving/Fumbles/Interceptions/Defensive/
// Kick_returns/Punt_returns/Kicking/Punting. Acá mapeamos las que hoy alimentan el Roster
// (ver documento de diseño del Roster NFL) — el resto no se pierde porque el partido completo
// (fusionarPartido) guarda estadisticasJugadores tal cual, sin recortar nada.
//
// Fumbles e Interceptions son grupos SEPARADOS de Rushing/Receiving/Defensive en la API (un
// fumble o una intercepción no vienen adentro del grupo de carrera/recepción/defensa) — pero
// el Roster los muestra como una columna más de los botones "Carreras"/"Recepciones" (Fum) y
// "Defensa" (Int) en vez de como categorías propias. Se resuelve en el momento de leer para el
// Roster (combinando "corrida"+"fumbles", "recepcion"+"fumbles", "defensa"+"intercepciones"),
// no acá: acá se guardan por separado para no perder la procedencia real del dato.
const CATEGORIAS_JUGADOR = {
  Passing: "pase",
  Rushing: "corrida",
  Receiving: "recepcion",
  Defensive: "defensa",
  Kicking: "patada",
  Fumbles: "fumbles",
  Interceptions: "intercepciones"
};

// Junta, para UN partido, el objeto "juego" (con game/league/teams/scores, tal cual viene
// de /games?league=&season= o /games?id=) con las respuestas crudas de events/teams/players
// en un solo documento fusionado — ver esquema de partido:{gameId} en el documento de diseño.
function fusionarPartido(juego, eventos, estadisticasEquipos, estadisticasJugadores) {
  return {
    game: juego.game,
    league: juego.league,
    teams: juego.teams,
    scores: juego.scores,
    estadisticasEquipos: estadisticasEquipos || [],
    estadisticasJugadores: estadisticasJugadores || [],
    eventos: eventos || []
  };
}

// A partir de estadisticasJugadores (la forma cruda de /games/statistics/players: array de
// {team, groups:[{name, players:[{player:{id,name,image}, statistics:[{name,value}]}]}]}),
// devuelve una línea compacta por jugador para el índice jugador:{playerId}.
function extraerLineasJugadores(estadisticasJugadores) {
  const lineas = new Map(); // playerId -> { playerId, nombre, imagen, teamId, estadisticas }
  (estadisticasJugadores || []).forEach(grupoEquipo => {
    const teamId = grupoEquipo.team && grupoEquipo.team.id;
    (grupoEquipo.groups || []).forEach(grupo => {
      const categoriaKey = CATEGORIAS_JUGADOR[grupo.name];
      (grupo.players || []).forEach(p => {
        const playerId = p.player && p.player.id;
        if (!playerId) return;
        if (!lineas.has(playerId)) {
          lineas.set(playerId, {
            playerId, nombre: p.player.name, imagen: p.player.image || null,
            teamId, estadisticas: {}
          });
        }
        // Un jugador puede aparecer en más de un grupo (ej. un QB que también corrió) —
        // se van sumando categorías a la misma línea en vez de sobreescribirla.
        if (categoriaKey) lineas.get(playerId).estadisticas[categoriaKey] = p.statistics;
      });
    });
  });
  return [...lineas.values()];
}

// Guarda un lote de partidos NFL ya fusionados (ver fusionarPartido) en el store, uno por
// clave partido:{gameId}, y actualiza los índices equipo/jugador/jugador-perfil/liga-temporada
// — todo en paralelo, leyendo cada índice tocado una sola vez (no una vez por partido), igual
// que guardarLotePartidos hace para fútbol.
// opciones.liviano (NCAA, 25/12/2026): guarda solo partido:, equipo: y liga-temporada: — sin índices por
// jugador ni buscador, que con ~40.000 jugadores universitarios serían enormes. Se pueden armar
// después releyendo los partido: ya guardados, sin pedir nada a ESPN.
async function guardarLotePartidosNFL(store, partidos, opciones = {}) {
  const validos = partidos.filter(p => p.game && p.game.id && p.teams);
  if (!validos.length) return { procesados: 0 };

  // Paso 1: juntamos qué equipos, jugadores y temporadas aparecen en este lote, y leemos
  // sus índices actuales en paralelo.
  const teamIds = new Set();
  const seasons = new Set();
  const lineasPorPartido = new Map(); // gameId -> [{playerId, nombre, imagen, teamId, estadisticas}]
  validos.forEach(p => {
    if (p.teams.home) teamIds.add(p.teams.home.id);
    if (p.teams.away) teamIds.add(p.teams.away.id);
    if (p.league && p.league.season) seasons.add(p.league.season);
    lineasPorPartido.set(p.game.id, extraerLineasJugadores(p.estadisticasJugadores));
  });
  const playerIds = new Set();
  if (!opciones.liviano) lineasPorPartido.forEach(lineas => lineas.forEach(l => playerIds.add(l.playerId)));

  const teamIdsArr = [...teamIds].filter(Boolean);
  const playerIdsArr = [...playerIds].filter(Boolean);
  const seasonsArr = [...seasons];

  const [indicesEquipo, indicesJugador, perfilesJugador, indicesTemporada, indicesEquipoJugadores, indiceBusquedaActual] = await Promise.all([
    Promise.all(teamIdsArr.map(id => store.get(claveNflIndiceEquipo(id), { type: "json" }).catch(() => null))),
    Promise.all(playerIdsArr.map(id => store.get(claveNflIndiceJugador(id), { type: "json" }).catch(() => null))),
    Promise.all(playerIdsArr.map(id => store.get(claveNflPerfilJugador(id), { type: "json" }).catch(() => null))),
    Promise.all(seasonsArr.map(s => store.get(claveNflIndiceTemporada(s), { type: "json" }).catch(() => null))),
    Promise.all(teamIdsArr.map(id => store.get(claveNflIndiceEquipoJugadores(id), { type: "json" }).catch(() => null))),
    opciones.liviano ? null : store.get(claveNflIndiceBusquedaJugadores(), { type: "json" }).catch(() => null)
  ]);
  const indices = new Map(teamIdsArr.map((id, i) => [id, indicesEquipo[i] || []]));
  const indicesJug = new Map(playerIdsArr.map((id, i) => [id, indicesJugador[i] || []]));
  const perfiles = new Map(playerIdsArr.map((id, i) => [id, perfilesJugador[i] || null]));
  const indicesTemp = new Map(seasonsArr.map((s, i) => [s, indicesTemporada[i] || []]));
  const indicesEquipoJug = new Map(teamIdsArr.map((id, i) => [id, indicesEquipoJugadores[i] || []]));
  const indiceBusqueda = new Map((indiceBusquedaActual || []).map(e => [e.playerId, e]));

  // Paso 2: actualizamos todo en memoria (sin I/O acá).
  validos.forEach(p => {
    const gameId = p.game.id;
    // p.game.date.timestamp es un epoch en segundos (confirmado por el uso que ya hace
    // football.js para ordenar partidos de americano) — se guarda como ISO string en los
    // índices para que "new Date(fecha)" funcione igual que en la base de fútbol.
    const fecha = p.game.date && p.game.date.timestamp
      ? new Date(p.game.date.timestamp * 1000).toISOString()
      : (p.game.date && p.game.date.date) || null;
    const season = p.league && p.league.season;
    const stage = p.game.stage || null;
    const week = p.game.week || null;
    const homeId = p.teams.home && p.teams.home.id;
    const awayId = p.teams.away && p.teams.away.id;
    const lineas = opciones.liviano ? [] : (lineasPorPartido.get(gameId) || []);

    // Índice por equipo: una entrada por partido, en la lista de CADA equipo que jugó.
    [{ teamId: homeId, oponenteId: awayId, esLocal: true }, { teamId: awayId, oponenteId: homeId, esLocal: false }]
      .forEach(({ teamId, oponenteId, esLocal }) => {
        if (!teamId) return;
        const lista = indices.get(teamId);
        if (!lista) return;
        const idx = lista.findIndex(e => e.gameId === gameId);
        const entrada = { gameId, fecha, season, stage, week, oponenteId, esLocal };
        if (idx === -1) lista.push(entrada); else lista[idx] = entrada;
      });

    // Índice por temporada: todos los gameId de esa temporada (para saber qué ya está).
    if (season != null) {
      const listaTemp = indicesTemp.get(season);
      if (listaTemp && !listaTemp.some(e => e.gameId === gameId)) {
        listaTemp.push({ gameId, fecha, stage, week, homeId, awayId });
      }
    }

    // Índice por jugador: una línea de estadística por partido, más el perfil liviano.
    lineas.forEach(l => {
      const listaJug = indicesJug.get(l.playerId);
      if (!listaJug) return;
      const oponenteId = l.teamId === homeId ? awayId : homeId;
      const entradaJug = {
        gameId, fecha, season, stage, week,
        teamId: l.teamId, oponenteId, esLocal: l.teamId === homeId,
        estadisticas: l.estadisticas
      };
      const idx = listaJug.findIndex(e => e.gameId === gameId);
      if (idx === -1) listaJug.push(entradaJug); else listaJug[idx] = entradaJug;

      // Índice equipo-jugadores: qué playerIds jugaron para este equipo en esta temporada
      // (para armar el Roster sin escanear todos los jugador-perfil: guardados).
      if (l.teamId != null && season != null) {
        const listaEquipoJug = indicesEquipoJug.get(l.teamId);
        if (listaEquipoJug && !listaEquipoJug.some(e => e.playerId === l.playerId && e.season === season)) {
          listaEquipoJug.push({ playerId: l.playerId, season });
        }
      }

      // Perfil: se actualiza siempre con el equipo/temporada más reciente que veamos, y se
      // acumula un historial por temporada (los jugadores cambian de equipo entre años).
      let perfil = perfiles.get(l.playerId);
      if (!perfil) perfil = { playerId: l.playerId, nombre: l.nombre, imagen: l.imagen, equiposPorTemporada: {} };
      perfil.nombre = l.nombre;
      if (l.imagen) perfil.imagen = l.imagen;
      if (season != null) perfil.equiposPorTemporada[season] = l.teamId;
      perfiles.set(l.playerId, perfil);

      // Índice de búsqueda: se pisa con lo de ESTE partido (equipo/escudo incluidos, ya los
      // tenemos a mano acá sin pedir nada extra) — conserva la posición si ya se conocía por
      // un roster-scan previo, que este lote no trae.
      const equipoLinea = l.teamId === homeId ? p.teams.home : p.teams.away;
      const entradaBusqueda = indiceBusqueda.get(l.playerId) || { playerId: l.playerId, posicion: null };
      entradaBusqueda.nombre = l.nombre;
      entradaBusqueda.imagen = l.imagen || entradaBusqueda.imagen || null;
      if (equipoLinea) { entradaBusqueda.equipoNombre = equipoLinea.name; entradaBusqueda.equipoLogo = equipoLinea.logo || null; entradaBusqueda.equipoId = equipoLinea.id; }
      indiceBusqueda.set(l.playerId, entradaBusqueda);
    });
  });

  // Paso 3: escribimos todo lo tocado, en paralelo. Los índices por fecha quedan
  // descendente (más reciente primero), igual que en la base de fútbol.
  const porFechaDesc = (a, b) => new Date(b.fecha) - new Date(a.fecha);
  await Promise.all([
    ...validos.map(p => store.setJSON(claveNflPartido(p.game.id), p)),
    ...[...indices.entries()].map(([id, lista]) => { lista.sort(porFechaDesc); return store.setJSON(claveNflIndiceEquipo(id), lista); }),
    ...[...indicesJug.entries()].map(([id, lista]) => { lista.sort(porFechaDesc); return store.setJSON(claveNflIndiceJugador(id), lista); }),
    ...[...perfiles.entries()].map(([id, perfil]) => store.setJSON(claveNflPerfilJugador(id), perfil)),
    ...[...indicesTemp.entries()].map(([s, lista]) => { lista.sort(porFechaDesc); return store.setJSON(claveNflIndiceTemporada(s), lista); }),
    ...[...indicesEquipoJug.entries()].map(([id, lista]) => store.setJSON(claveNflIndiceEquipoJugadores(id), lista)),
    ...(opciones.liviano ? [] : [store.setJSON(claveNflIndiceBusquedaJugadores(), [...indiceBusqueda.values()])])
  ]);

  return { procesados: validos.length, equipos: teamIdsArr.length, jugadores: playerIdsArr.length };
}

// Guarda en jugador-perfil:{playerId} los datos de PERFIL que trae /players (posición,
// dorsal, altura, peso, universidad, años de experiencia, edad) — a diferencia de
// guardarLotePartidosNFL (que viene de /games/statistics/players, por partido), esto viene
// del roster por equipo/temporada (nfl-roster-scan.js) y no depende de que el jugador haya
// sumado estadísticas en ningún partido puntual. Es un dato del JUGADOR, no del equipo: un
// trade a mitad de temporada no lo borra, solo se actualiza equiposPorTemporada aparte
// (guardarLotePartidosNFL sigue siendo la única fuente de esa parte).
async function guardarPerfilesJugadorNFL(store, jugadoresConPerfil) {
  const validos = jugadoresConPerfil.filter(j => j && j.id);
  if (!validos.length) return { actualizados: 0 };

  const [perfilesExistentes, indiceBusquedaActual] = await Promise.all([
    Promise.all(validos.map(j => store.get(claveNflPerfilJugador(j.id), { type: "json" }).catch(() => null))),
    store.get(claveNflIndiceBusquedaJugadores(), { type: "json" }).catch(() => null)
  ]);
  const indiceBusqueda = new Map((indiceBusquedaActual || []).map(e => [e.playerId, e]));

  const escrituras = validos.map((j, i) => {
    let perfil = perfilesExistentes[i] || { playerId: j.id, nombre: j.name, imagen: j.image || null, equiposPorTemporada: {} };
    perfil.nombre = j.name || perfil.nombre;
    if (j.image) perfil.imagen = j.image;
    perfil.posicion = j.position || null;
    perfil.dorsal = j.number != null ? j.number : null;
    perfil.altura = j.height || null;
    perfil.peso = j.weight || null;
    perfil.universidad = j.college || null;
    perfil.experiencia = j.experience != null ? j.experience : null;
    perfil.edad = j.age != null ? j.age : null; // se refresca solo (cumpleaños, etc.) en cada scan semanal, no hace falta calcularla a mano

    // Completa la posición en el índice de búsqueda (el roster-scan es la única fuente de
    // esta; guardarLotePartidosNFL no la conoce) — si el jugador nunca apareció en un
    // partido procesado todavía, lo da de alta igual, sin equipo/escudo hasta que aparezca.
    let entradaBusqueda = indiceBusqueda.get(j.id) || { playerId: j.id, nombre: perfil.nombre, imagen: perfil.imagen || null };
    entradaBusqueda.nombre = perfil.nombre;
    entradaBusqueda.posicion = j.position || null;
    if (j.image) entradaBusqueda.imagen = j.image;
    indiceBusqueda.set(j.id, entradaBusqueda);

    return store.setJSON(claveNflPerfilJugador(j.id), perfil);
  });
  escrituras.push(store.setJSON(claveNflIndiceBusquedaJugadores(), [...indiceBusqueda.values()]));
  await Promise.all(escrituras);
  return { actualizados: validos.length };
}

module.exports = {
  LIGA_NFL, TEMPORADAS_OBJETIVO, STATUS_FINALIZADOS_AMERICANO, ETAPAS_OBJETIVO,
  claveNflPartido, claveNflIndiceEquipo, claveNflIndiceJugador, claveNflPerfilJugador, claveNflIndiceTemporada, claveColaRevisionNFL,
  claveNflIndiceEquipoJugadores, claveNflIndiceBusquedaJugadores,
  fusionarPartido, extraerLineasJugadores, guardarLotePartidosNFL, agregarAColaRevisionNFL, quitarDeColaRevisionNFL,
  guardarPerfilesJugadorNFL
};
