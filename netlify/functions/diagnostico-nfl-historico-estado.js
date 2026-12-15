// Diagnóstico puntual, descartable — muestra el estado actual del backfill de NFL: en
// qué quedó el cursor, cuántas claves de cada tipo hay guardadas en el store
// "nfl-historico", y una muestra de una entrada real de cada tipo (partido, equipo,
// jugador, jugador-perfil) para poder revisar a ojo que el esquema se está guardando
// como lo pensamos, sin tener que confiar solo en los contadores.
//
// Uso: sin parámetros. Opcional ?muestraPartido=<gameId> para ver un partido puntual
// completo (si no se pasa, se usa el primero que aparezca). Opcional ?muestraJugador=<playerId>
// para elegir el jugador de la muestra (jugador Y perfil) — sin esto se usa el primero que
// aparezca en la lista, que puede ser un jugador retirado/sin equipo actual (ej. playerId=1,
// Derek Carr) y no sirve para confirmar si el scan de plantel semanal lo actualizó.

const { getStore, connectLambda } = require("@netlify/blobs");

exports.handler = async function (event) {
  connectLambda(event);
  // consistency:"strong" no anda en este entorno (ver el comentario en nfl-backfill.js) —
  // consistencia eventual (el default). Este diagnóstico puede mostrar, ocasionalmente,
  // un estado unos segundos viejo si se consulta justo después de correr el backfill.
  const store = getStore("nfl-historico");
  const p = (event.queryStringParameters || {});

  // Diagnóstico temporal — igual que en nfl-backfill.js: si algo falla, que el error
  // diga qué operación fue. Los logs de Netlify están caídos ahora mismo, así que esto
  // es la única forma de ver dónde pincha exactamente.
  async function paso(nombre, promesa) {
    try {
      return await promesa;
    } catch (e) {
      e.pasoNFL = nombre;
      throw e;
    }
  }

  try {
    const cursor = await paso("get-cursor", store.get("backfill-nfl:cursor", { type: "json" }));
    const colaRevision = (await paso("get-cola", store.get("cola-revision-nfl", { type: "json" })).catch(() => null)) || [];

    async function contarYMuestra(prefix) {
      let claves = [];
      let cursorPagina;
      do {
        const pagina = await paso(`list-${prefix}`, store.list({ prefix, cursor: cursorPagina }));
        claves.push(...pagina.blobs.map(b => b.key));
        cursorPagina = pagina.cursor;
      } while (cursorPagina);
      return claves;
    }

    const [clavesPartido, clavesEquipo, clavesJugador, clavesPerfil, clavesTemporada] = await Promise.all([
      contarYMuestra("partido:"), contarYMuestra("equipo:"), contarYMuestra("jugador:"),
      contarYMuestra("jugador-perfil:"), contarYMuestra("liga-temporada:")
    ]);

    const claveMuestraPartido = p.muestraPartido ? `partido:${p.muestraPartido}` : clavesPartido[0];
    const claveMuestraJugador = p.muestraJugador ? `jugador:${p.muestraJugador}` : clavesJugador[0];
    const claveMuestraPerfil = p.muestraJugador ? `jugador-perfil:${p.muestraJugador}` : clavesPerfil[0];
    const [muestraPartido, muestraEquipo, muestraJugador, muestraPerfil] = await Promise.all([
      claveMuestraPartido ? paso("get-muestra-partido", store.get(claveMuestraPartido, { type: "json" })) : null,
      clavesEquipo[0] ? paso("get-muestra-equipo", store.get(clavesEquipo[0], { type: "json" })) : null,
      claveMuestraJugador ? paso("get-muestra-jugador", store.get(claveMuestraJugador, { type: "json" })) : null,
      claveMuestraPerfil ? paso("get-muestra-perfil", store.get(claveMuestraPerfil, { type: "json" })) : null
    ]);

    // Respuesta a propósito COMPACTA (nada de arrays enormes como cursor.pendientes ni el
    // partido crudo completo) — lo que importa para revisar el backfill a ojo entra en
    // pocos KB: contadores, en qué quedó el cursor, y un extracto chico de cada muestra.
    const resumenPartido = muestraPartido ? {
      gameId: muestraPartido.game && muestraPartido.game.id,
      stage: muestraPartido.game && muestraPartido.game.stage,
      week: muestraPartido.game && muestraPartido.game.week,
      teams: muestraPartido.teams,
      tieneEstadisticasEquipos: Array.isArray(muestraPartido.estadisticasEquipos) && muestraPartido.estadisticasEquipos.length > 0,
      tieneEstadisticasJugadores: Array.isArray(muestraPartido.estadisticasJugadores) && muestraPartido.estadisticasJugadores.length > 0,
      cantidadEventos: Array.isArray(muestraPartido.eventos) ? muestraPartido.eventos.length : 0
    } : null;

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
      body: JSON.stringify({
        cursor: cursor ? { temporadaIdx: cursor.temporadaIdx, terminado: cursor.terminado, partidosPendientesDeEstaTemporada: cursor.pendientes ? cursor.pendientes.length : 0 } : null,
        conteos: {
          partidos: clavesPartido.length, equipos: clavesEquipo.length,
          jugadores: clavesJugador.length, perfiles: clavesPerfil.length, temporadas: clavesTemporada.length
        },
        colaRevision: { cantidad: colaRevision.length, primeras: colaRevision.slice(0, 10) },
        muestras: { partido: resumenPartido, equipo: muestraEquipo, jugador: muestraJugador, perfil: muestraPerfil }
      }, null, 2)
    };
  } catch (e) {
    return { statusCode: 200, body: JSON.stringify({ error: e.message, paso: e.pasoNFL || null, stack: (e.stack || "").split("\n").slice(0, 5).join(" | ") }) };
  }
};
