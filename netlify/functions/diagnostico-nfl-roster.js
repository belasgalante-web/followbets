// Diagnóstico puntual, descartable — para depurar por qué el Roster devuelve 0 jugadores.
// Uso: ?team=<teamId numérico real, sin el prefijo "americano-">
// Muestra el índice equipo-jugadores:{team} tal cual está guardado (para ver qué temporadas
// y qué tipo de dato tiene "season" — string vs número, causa típica de un filtro que nunca
// matchea), más una muestra de jugador:{playerId} de la lista si hay alguna.

const { getStore, connectLambda } = require("@netlify/blobs");
const { claveNflIndiceEquipoJugadores, claveNflIndiceJugador, claveNflPerfilJugador } = require("./lib/nfl-historico");

exports.handler = async function (event) {
  connectLambda(event);
  const store = getStore("nfl-historico");
  const p = event.queryStringParameters || {};

  try {
    if (!p.team) {
      // Sin ?team=, listamos todas las claves equipo-jugadores: guardadas (para no necesitar
      // saber de antemano un id de equipo real) y mostramos un resumen de las primeras.
      let claves = [];
      let cursor;
      do {
        const pagina = await store.list({ prefix: "equipo-jugadores:", cursor });
        claves.push(...pagina.blobs.map(b => b.key));
        cursor = pagina.cursor;
      } while (cursor);
      const muestras = await Promise.all(claves.slice(0, 8).map(async k => {
        const lista = await store.get(k, { type: "json" }).catch(() => null);
        return { clave: k, cantidadEntradas: lista ? lista.length : 0, temporadasVistas: lista ? [...new Set(lista.map(e => e.season))] : [] };
      }));
      return salida({ totalClavesEquipoJugadores: claves.length, muestras, añoActualServidor: new Date().getFullYear() });
    }
    const teamId = Number(p.team);
    const lista = await store.get(claveNflIndiceEquipoJugadores(teamId), { type: "json" }).catch(() => null);
    const listaConTiposDeSeason = (lista || []).slice(0, 20).map(e => ({ playerId: e.playerId, season: e.season, tipoSeason: typeof e.season }));
    const temporadasVistas = [...new Set((lista || []).map(e => e.season))];

    let muestraJugador = null;
    if (lista && lista.length) {
      const primerPlayerId = lista[0].playerId;
      const [indiceJug, perfil] = await Promise.all([
        store.get(claveNflIndiceJugador(primerPlayerId), { type: "json" }).catch(() => null),
        store.get(claveNflPerfilJugador(primerPlayerId), { type: "json" }).catch(() => null)
      ]);
      muestraJugador = {
        playerId: primerPlayerId,
        perfilNombre: perfil && perfil.nombre,
        cantidadEntradas: indiceJug ? indiceJug.length : 0,
        primeraEntrada: indiceJug ? indiceJug[0] : null
      };
    }

    return salida({
      teamIdBuscado: teamId,
      indiceEquipoJugadoresExiste: !!lista,
      cantidadEntradasEquipoJugadores: lista ? lista.length : 0,
      temporadasVistas,
      primerasEntradas: listaConTiposDeSeason,
      muestraJugador,
      añoActualServidor: new Date().getFullYear()
    });
  } catch (e) {
    return salida({ error: e.message, stack: (e.stack || "").split("\n").slice(0, 5).join(" | ") });
  }
};

function salida(obj) {
  return { statusCode: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(obj, null, 2) };
}
