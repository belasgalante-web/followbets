// Función de UNA SOLA EJECUCIÓN (manual, se dispara a mano desde el panel de Netlify) —
// reconstruye desde cero el índice liviano del buscador global para jugadores de NFL
// (indice-busqueda-jugadores, ver claveNflIndiceBusquedaJugadores en lib/nfl-historico.js).
//
// Hace falta porque guardarLotePartidosNFL / guardarPerfilesJugadorNFL solo mantienen el
// índice al día para partidos/roster-scans procesados DE ACÁ EN ADELANTE — todo lo que ya
// estaba backfileado antes de que existiera el índice no quedó reflejado. Se corre UNA VEZ
// después de desplegar este cambio; de ahí en más el índice se mantiene solo.
//
// Recorre TODOS los jugador-perfil:{id} guardados (paginado con cursor, igual que ya hace
// nfl-roster-scan.js con equipo:{id}), y para cada jugador resuelve su equipo actual a partir
// de equiposPorTemporada (la temporada más reciente con equipo asignado). Para no pedir el
// nombre/escudo de cada equipo una por una, agrupa los jugadores por equipo y resuelve el
// nombre/escudo de cada equipo UNA sola vez: toma su partido más reciente (equipo:{teamId},
// ya viene ordenado por fecha descendente) y lee ese partido completo (partido:{gameId}) para
// sacar el lado (home/away) que corresponde a ese teamId.

const { getStore, connectLambda } = require("@netlify/blobs");
const { claveNflIndiceEquipo, claveNflPartido, claveNflIndiceBusquedaJugadores } = require("./lib/nfl-historico");

exports.handler = async function (event) {
  connectLambda(event);
  const store = getStore("nfl-historico");

  try {
    // 1) Listar todas las claves jugador-perfil:*
    let claves = [];
    let cursorPagina;
    do {
      const pagina = await store.list({ prefix: "jugador-perfil:", cursor: cursorPagina });
      claves.push(...pagina.blobs.map(b => b.key));
      cursorPagina = pagina.cursor;
    } while (cursorPagina);

    if (!claves.length) {
      return responder(200, { mensaje: "No hay ningún jugador-perfil guardado todavía." });
    }

    // 2) Traer todos los perfiles
    const perfiles = await Promise.all(claves.map(k => store.get(k, { type: "json" }).catch(() => null)));

    // 3) Para cada perfil, resolver su teamId actual (temporada más reciente con equipo)
    const entradas = [];
    const teamIdsUnicos = new Set();
    perfiles.forEach(perfil => {
      if (!perfil || !perfil.playerId || !perfil.nombre) return;
      let teamId = null;
      if (perfil.equiposPorTemporada && typeof perfil.equiposPorTemporada === "object") {
        const temporadas = Object.keys(perfil.equiposPorTemporada).map(Number).filter(n => !isNaN(n)).sort((a, b) => b - a);
        for (const t of temporadas) {
          if (perfil.equiposPorTemporada[t] != null) { teamId = perfil.equiposPorTemporada[t]; break; }
        }
      }
      entradas.push({
        playerId: perfil.playerId,
        nombre: perfil.nombre,
        imagen: perfil.imagen || null,
        posicion: perfil.posicion || null,
        equipoId: teamId
      });
      if (teamId != null) teamIdsUnicos.add(teamId);
    });

    // 4) Resolver nombre/escudo de cada equipo único, a partir de su partido más reciente
    const infoEquipo = new Map(); // teamId -> {nombre, logo}
    await Promise.all([...teamIdsUnicos].map(async teamId => {
      try {
        const indiceEquipo = (await store.get(claveNflIndiceEquipo(teamId), { type: "json" }).catch(() => null)) || [];
        if (!indiceEquipo.length) return;
        const gameId = indiceEquipo[0].gameId; // ya viene ordenado por fecha descendente
        const partido = await store.get(claveNflPartido(gameId), { type: "json" }).catch(() => null);
        if (!partido || !partido.teams) return;
        const lado = Number(partido.teams.home && partido.teams.home.id) === Number(teamId) ? partido.teams.home : partido.teams.away;
        if (lado) infoEquipo.set(teamId, { nombre: lado.name, logo: lado.logo || null });
      } catch (e) { /* si falla un equipo puntual, el resto sigue */ }
    }));

    // 5) Armar el índice final
    const indice = entradas.map(e => {
      const info = e.equipoId != null ? infoEquipo.get(e.equipoId) : null;
      return {
        playerId: e.playerId,
        nombre: e.nombre,
        imagen: e.imagen,
        posicion: e.posicion,
        equipoId: e.equipoId != null ? e.equipoId : null,
        equipoNombre: info ? info.nombre : null,
        equipoLogo: info ? info.logo : null
      };
    });

    await store.setJSON(claveNflIndiceBusquedaJugadores(), indice);

    return responder(200, { mensaje: "Índice reconstruido.", jugadores: indice.length, equipos: teamIdsUnicos.size });
  } catch (err) {
    return responder(502, { error: "Falló la reconstrucción del índice de búsqueda NFL.", detalle: err.message });
  }
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(bodyObj) };
}
