// Helpers compartidos para "nuestra propia base de datos" de partidos — guarda el
// partido COMPLETO tal como lo devuelve la API (estadísticas de equipo, jugador por
// jugador, alineaciones, eventos, árbitro) para no tener que volver a pedirlo nunca más.

const { getStore } = require("@netlify/blobs");
const { resolverClave, extraerNombreCompleto, extraerPais, normalizarParaMatch } = require("./arbitros-comun");

// Las 12 ligas objetivo, con ID confirmado contra la API real.
const LIGAS_OBJETIVO = [
  128, 39, 135, 140,      // Liga Profesional Arg. · Premier League · Serie A (Italia) · La Liga
  71, 61, 78, 88, 94, 203, 262, 253  // Serie A (Brasil) · Ligue 1 · Bundesliga · Eredivisie · Primeira Liga · Süper Lig · Liga MX · MLS
];

// Las ligas europeas numeran la temporada por el año de ARRANQUE (la "2024" va de
// agosto 2024 a mayo 2025), mientras que Argentina la numera por año calendario (la
// "2025" es todo 2025). Como el 1/1/2025 cae en el medio de la temporada europea
// "2024", probamos las 3 temporadas para las 4 ligas por igual y filtramos por fecha
// real después — mismo criterio que ya usa arbitros-backfill.js.
const TEMPORADAS_OBJETIVO = [2024, 2025, 2026];

function claveFixture(fixtureId) {
  return `partido:${fixtureId}`;
}
function claveIndiceEquipo(teamId) {
  return `equipo:${teamId}`;
}
function claveIndiceLiga(leagueId) {
  return `liga:${leagueId}`;
}
function claveIndiceArbitroResultado(claveArbitro) {
  return `arbitro-resultado:${claveArbitro}`;
}

// Clásicos con rivalidad reconocida — compartido entre todos los mercados del
// predictor (Faltas, Remates, etc.), para que nunca haya dos copias de esta lista
// que se puedan desincronizar entre sí. Cada mercado decide POR SU CUENTA si el hecho
// de ser clásico ajusta el cálculo o no — acá solo vive la detección.
const DERBIES_CONOCIDOS = [
  [451, 435], [436, 453], [460, 445], [457, 437], [434, 450], [456, 440], [449, 446],
  [42, 47], [66, 54], [55, 36], [51, 52], [49, 47], [45, 40], [63, 33], [33, 50],
  [34, 746], [65, 69], [41, 1355], [48, 58], [39, 60], [57, 71],
  [505, 489], [496, 505], [496, 503], [497, 487], [492, 497], [492, 496], [502, 496], [500, 502],
  [529, 541], [530, 541], [536, 543], [531, 548], [532, 539], [529, 540], [538, 544]
];
function esDerbi(idA, idB) {
  if (!idA || !idB) return false;
  return DERBIES_CONOCIDOS.some(([x, y]) =>
    (String(x) === String(idA) && String(y) === String(idB)) ||
    (String(x) === String(idB) && String(y) === String(idA))
  );
}

// Guarda un lote de partidos completos (respuesta cruda de /fixtures?ids=...) en el
// store, uno por clave, Y mantiene un índice liviano por equipo — fixtureId, fecha,
// liga y RIVAL de ese partido puntual (para poder armar H2H sin releer nada) — para
// poder preguntar "todos los partidos de este equipo" sin tener que leer los miles de
// partidos guardados uno por uno.
//
// El índice se actualiza SIEMPRE, haya sido el partido nuevo o ya existente — así,
// si algún día volvemos a pasar por acá los mismos partidos (por ejemplo, un reindex),
// también sirve para reparar índices que hayan quedado desactualizados.
//
// Todo en paralelo (Promise.all) en vez de una lectura/escritura por vez — con el
// volumen de partidos que manejamos, hacerlo secuencial se acerca demasiado al límite
// de tiempo de ejecución de Netlify.
async function guardarLotePartidos(store, partidos) {
  const validos = partidos.filter(item => item.fixture && item.fixture.id && item.teams);

  // Paso 1: chequeamos cuáles son nuevos y los guardamos, todo en paralelo.
  const yaExisten = await Promise.all(validos.map(item =>
    store.get(claveFixture(item.fixture.id), { type: "json" }).catch(() => null)
  ));
  const nuevosItems = validos.filter((item, i) => !yaExisten[i]);
  await Promise.all(nuevosItems.map(item => store.setJSON(claveFixture(item.fixture.id), item)));

  // Igual que arbitros-comun.js: si alguno de estos partidos NUEVOS trae un árbitro que
  // no matchea ninguna variante conocida del mapeo, lo anotamos en la MISMA cola de
  // pendientes que ya usa ese sistema (store "arbitros", clave "arbitros:pendientes") —
  // un solo lugar para revisar, sea cual sea el proceso que lo haya encontrado primero.
  // Solo miramos partidos nuevos (no released existentes) para no reprocesar siempre lo
  // mismo en cada corrida.
  const pendientesVistos = new Map();
  nuevosItems.forEach(item => {
    const nombreCompleto = extraerNombreCompleto(item.fixture.referee);
    if (!nombreCompleto) return;
    const { mapeado } = resolverClave(nombreCompleto);
    if (!mapeado) pendientesVistos.set(nombreCompleto, extraerPais(item.fixture.referee));
  });
  if (pendientesVistos.size) {
    const storeArbitros = getStore("arbitros");
    let pendientes = [];
    try {
      const existente = await storeArbitros.get("arbitros:pendientes", { type: "json" });
      if (existente) pendientes = existente;
    } catch (e) {
      // Todavía no existía la cola: arranca vacía.
    }
    const normalizadosExistentes = new Set(pendientes.map(p => normalizarParaMatch(p.nombre)));
    let cambio = false;
    for (const [nombre, pais] of pendientesVistos) {
      const norm = normalizarParaMatch(nombre);
      if (!normalizadosExistentes.has(norm)) {
        pendientes.push({ nombre, pais });
        normalizadosExistentes.add(norm);
        cambio = true;
      }
    }
    if (cambio) await storeArbitros.setJSON("arbitros:pendientes", pendientes);
  }

  // Paso 2: juntamos qué equipos y qué ligas aparecen en este lote, y leemos sus
  // índices actuales en paralelo (una sola vez por clave, no una vez por partido).
  const teamIds = new Set();
  const leagueIds = new Set();
  const clavesArbitro = new Set();
  validos.forEach(item => {
    teamIds.add(item.teams.home.id); teamIds.add(item.teams.away.id);
    if (item.league && item.league.id) leagueIds.add(item.league.id);
    const nombreCompleto = extraerNombreCompleto(item.fixture.referee);
    if (nombreCompleto) {
      const { clave, mapeado } = resolverClave(nombreCompleto);
      if (mapeado) clavesArbitro.add(clave);
    }
  });
  const teamIdsArr = [...teamIds].filter(Boolean);
  const leagueIdsArr = [...leagueIds];
  const clavesArbitroArr = [...clavesArbitro];
  const [indicesActuales, indicesLigaActuales, indicesArbitroActuales] = await Promise.all([
    Promise.all(teamIdsArr.map(teamId => store.get(claveIndiceEquipo(teamId), { type: "json" }).catch(() => null))),
    Promise.all(leagueIdsArr.map(ligaId => store.get(claveIndiceLiga(ligaId), { type: "json" }).catch(() => null))),
    Promise.all(clavesArbitroArr.map(clave => store.get(claveIndiceArbitroResultado(clave), { type: "json" }).catch(() => null)))
  ]);
  const indices = new Map(teamIdsArr.map((teamId, i) => [teamId, indicesActuales[i] || []]));
  const indicesLiga = new Map(leagueIdsArr.map((ligaId, i) => [ligaId, indicesLigaActuales[i] || []]));
  const indicesArbitro = new Map(clavesArbitroArr.map((clave, i) => [clave, indicesArbitroActuales[i] || []]));

  // Paso 3: actualizamos los índices en memoria (sin I/O acá, es rápido).
  validos.forEach(item => {
    const golesHome = item.goals ? item.goals.home : null;
    const golesAway = item.goals ? item.goals.away : null;
    const statsHomeEquipo = (item.statistics || []).find(s => String(s.team.id) === String(item.teams.home.id));
    const statsAwayEquipo = (item.statistics || []).find(s => String(s.team.id) === String(item.teams.away.id));
    const statsHome = statsHomeEquipo ? statsHomeEquipo.statistics : null;
    const statsAway = statsAwayEquipo ? statsAwayEquipo.statistics : null;

    const pares = [
      { teamId: item.teams.home.id, rivalId: item.teams.away.id, esLocal: true, golesPropios: golesHome, golesRecibidos: golesAway, estadisticasPropias: statsHome, estadisticasRival: statsAway },
      { teamId: item.teams.away.id, rivalId: item.teams.home.id, esLocal: false, golesPropios: golesAway, golesRecibidos: golesHome, estadisticasPropias: statsAway, estadisticasRival: statsHome }
    ];
    pares.forEach(({ teamId, rivalId, esLocal, golesPropios, golesRecibidos, estadisticasPropias, estadisticasRival }) => {
      if (!teamId) return;
      const lista = indices.get(teamId);
      const idxExistente = lista.findIndex(e => e.fixtureId === item.fixture.id);
      const entradaNueva = {
        fixtureId: item.fixture.id, fecha: item.fixture.date, ligaId: item.league.id, rivalId, esLocal,
        golesPropios, golesRecibidos, estadisticasPropias, estadisticasRival
      };
      if (idxExistente === -1) lista.push(entradaNueva);
      else lista[idxExistente] = entradaNueva; // reemplaza la version vieja (sin estadísticas) por la nueva
    });

    if (item.league && item.league.id) {
      const listaLiga = indicesLiga.get(item.league.id);
      const idxExistente = listaLiga.findIndex(e => e.fixtureId === item.fixture.id);
      const entradaNueva = { fixtureId: item.fixture.id, fecha: item.fixture.date, golesHome, golesAway, homeId: item.teams.home.id, awayId: item.teams.away.id };
      if (idxExistente === -1) listaLiga.push(entradaNueva);
      else listaLiga[idxExistente] = entradaNueva; // reemplaza la version vieja (sin goles) por la nueva
    }

    const nombreCompleto = extraerNombreCompleto(item.fixture.referee);
    if (nombreCompleto) {
      const { clave, mapeado } = resolverClave(nombreCompleto);
      if (mapeado) {
        const listaArbitro = indicesArbitro.get(clave);
        if (listaArbitro) {
          const idxExistenteArb = listaArbitro.findIndex(e => e.fixtureId === item.fixture.id);
          const entradaArbitro = { fixtureId: item.fixture.id, fecha: item.fixture.date, ligaId: item.league.id, golesHome, golesAway };
          if (idxExistenteArb === -1) listaArbitro.push(entradaArbitro);
          else listaArbitro[idxExistenteArb] = entradaArbitro;
        }
      }
    }
  });

  // Paso 4: escribimos todos los índices tocados, en paralelo.
  await Promise.all([
    ...[...indices.entries()].map(([teamId, lista]) => {
      lista.sort((a, b) => new Date(b.fecha) - new Date(a.fecha));
      return store.setJSON(claveIndiceEquipo(teamId), lista);
    }),
    ...[...indicesLiga.entries()].map(([ligaId, lista]) => {
      lista.sort((a, b) => new Date(b.fecha) - new Date(a.fecha));
      return store.setJSON(claveIndiceLiga(ligaId), lista);
    }),
    ...[...indicesArbitro.entries()].map(([clave, lista]) => {
      lista.sort((a, b) => new Date(b.fecha) - new Date(a.fecha));
      return store.setJSON(claveIndiceArbitroResultado(clave), lista);
    })
  ]);

  return { procesados: partidos.length, nuevos: nuevosItems.length, pendientesNuevos: pendientesVistos.size };
}

module.exports = { LIGAS_OBJETIVO, TEMPORADAS_OBJETIVO, claveFixture, claveIndiceEquipo, claveIndiceLiga, claveIndiceArbitroResultado, guardarLotePartidos, esDerbi, DERBIES_CONOCIDOS };
