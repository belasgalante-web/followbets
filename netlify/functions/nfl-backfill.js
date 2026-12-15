// Carga histórica de fútbol americano (NFL): recorre las temporadas 2022-2026 y, para
// cada partido ya finalizado, trae eventos + estadísticas de equipo + estadísticas de
// jugador, las fusiona con el partido y las guarda en la base histórica propia (store
// "nfl-historico") — ver el documento de diseño "NFL — Base de datos de partidos y
// jugadores": https://claude.ai/artifact/6JU5rS7riWLPwQrGMQbJz8
//
// Mismo mecanismo de cursor resumible que partidos-backfill.js: avanza de a un puñado de
// partidos por corrida y guarda dónde quedó, porque toda una temporada no entra en una
// sola ejecución (el límite real es el tiempo de ejecución de Netlify, no la cuota de la
// API — con el plan Pro sobra presupuesto de pedidos).

const { getStore, connectLambda } = require("@netlify/blobs");
const {
  LIGA_NFL, TEMPORADAS_OBJETIVO, STATUS_FINALIZADOS_AMERICANO, ETAPAS_OBJETIVO,
  claveNflIndiceTemporada, fusionarPartido, guardarLotePartidosNFL,
  agregarAColaRevisionNFL, quitarDeColaRevisionNFL
} = require("./lib/nfl-historico");

const BASE_URL_AMERICANO = "https://v1.american-football.api-sports.io";
// Cada partido son 3 pedidos adicionales (events + teams + players), contra 1 solo de
// fútbol — el trabajo por partido es varias veces mayor. Se arranca en 8 y se ajusta según
// cuánto tarde en la práctica (mismo criterio que usó fútbol para bajar de 60 a 40 a 15).
const TOPE_POR_CORRIDA = 8;
// Procesar los 8 partidos de una corrida TODOS en paralelo (24 pedidos casi simultáneos)
// hizo que algunas respuestas volvieran vacías (confirmado: un partido real de temporada
// regular con estadísticas de equipo en la API, pero guardado sin ellas) — probablemente
// un límite de pedidos simultáneos de la API, no de cuota diaria. Se procesan de a
// GRUPOS_SIMULTANEOS partidos por vez en vez de todos juntos.
const GRUPOS_SIMULTANEOS = 3;
// Reintentos con espera creciente (backoff) antes de darnos por vencidos con una parte de
// un partido — con el presupuesto del plan Pro, pedir de más no cuesta nada; lo que no
// queremos es guardar un partido incompleto por un hiccup pasajero de la API que con
// insistir un poco más se resolvía solo.
const ESPERAS_REINTENTO_MS = [400, 800, 1600, 3200];

// fetch + parse con reintentos (ver ESPERAS_REINTENTO_MS) si la API devuelve error o la
// respuesta no es la esperada.
// Diagnóstico temporal — envuelve una llamada al store para que, si falla, el error
// diga exactamente cuál operación fue (no solo el mensaje genérico de la librería).
// Nos hace falta porque los logs de Netlify están caídos ("Function logs are
// currently unavailable") y no hay otra forma de ver un stack trace real ahora mismo.
async function paso(nombre, promesa) {
  try {
    return await promesa;
  } catch (e) {
    e.pasoNFL = nombre;
    throw e;
  }
}

async function pedirConReintento(url, headers) {
  let ultimoError = null;
  for (let intento = 0; intento <= ESPERAS_REINTENTO_MS.length; intento++) {
    try {
      const resp = await fetch(url, { headers });
      const data = await resp.json();
      if (data.errors && (Array.isArray(data.errors) ? data.errors.length : Object.keys(data.errors).length)) {
        ultimoError = JSON.stringify(data.errors);
      } else {
        return { response: data.response, error: null };
      }
    } catch (e) {
      ultimoError = e.message;
    }
    if (intento < ESPERAS_REINTENTO_MS.length) await new Promise(r => setTimeout(r, ESPERAS_REINTENTO_MS[intento]));
  }
  return { response: null, error: ultimoError };
}

// Las acciones manuales (reset total, reconciliar el cursor, reprocesar la cola de
// revisión) viven en nfl-backfill-admin.js, una función SIN cron — esta función tiene
// schedule en netlify.toml, y Netlify bloquea las llamadas manuales directas por URL a una
// función programada (responde vacío, no ejecuta el handler). Ver el comentario al
// principio de nfl-backfill-admin.js para el detalle completo.

exports.handler = async function (event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return responder(500, { error: "Falta configurar API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  // OJO — probamos consistency:"strong" acá y rompió con "the environment has not been
  // configured with a 'uncachedEdgeURL' property": este entorno de deploy no lo soporta.
  // Volvemos a consistencia eventual (el default). En la práctica esto significa: dos
  // corridas MANUALES muy pegadas una a la otra (segundos) pueden leer el cursor viejo y
  // reprocesar los mismos partidos — inofensivo porque guardarLotePartidosNFL es
  // idempotente, solo hace que una corrida "no avance". El cron real cada 3 minutos le
  // da tiempo de sobra a la escritura anterior para propagarse, así que no debería pasar
  // en producción. Para probar a mano: dejar unos segundos entre una corrida y la siguiente.
  const store = getStore("nfl-historico");

  try {
    let cursor = await paso("get-cursor", store.get("backfill-nfl:cursor", { type: "json" }));
    if (!cursor) cursor = { temporadaIdx: 0, pendientes: null, terminado: false };

    // Si la lista de temporadas objetivo creció desde la última vez que se terminó
    // (por ejemplo, arrancó una temporada nueva), seguimos desde donde quedó en vez de
    // asumir que no queda nada por hacer — mismo criterio que partidos-backfill.js.
    if (cursor.terminado && cursor.temporadaIdx < TEMPORADAS_OBJETIVO.length) {
      cursor.terminado = false;
      cursor.pendientes = null;
    }
    // Mantenimiento (03/10/2026): antes, una vez terminado el backfill, NUNCA más se agregaban
    // los partidos nuevos de la temporada en curso (no hay un "scan diario" de NFL como en
    // fútbol) — Ranks, Predictor y Elo de NFL quedaban congelados. Ahora, con el backfill
    // terminado, una vez por hora se vuelve a recorrer SOLO la última temporada: el mismo
    // circuito de siempre filtra los partidos ya guardados, así que solo pide los nuevos
    // (1 pedido de lista + 3 por partido nuevo).
    if (cursor.terminado) {
      const UNA_HORA = 60 * 60 * 1000;
      const ultimo = cursor.ultimoMantenimiento || 0;
      if (Date.now() - ultimo < UNA_HORA) {
        return responder(200, { mensaje: "Backfill NFL terminado; próximo chequeo de partidos nuevos en menos de una hora." });
      }
      cursor.ultimoMantenimiento = Date.now();
      cursor.temporadaIdx = TEMPORADAS_OBJETIVO.length - 1;
      cursor.pendientes = null;
      cursor.terminado = false;
    }

    let procesadosCupo = 0;
    const errores = [];
    const partidosFusionados = [];
    const paraColaRevision = []; // partes que agotaron reintentos: quedan anotadas, no se pierden en silencio

    let cortarPorFalloListaTemporada = false;
    const limpiezaColaListaTemporada = [];

    while (procesadosCupo < TOPE_POR_CORRIDA && !cursor.terminado) {
      const temporada = TEMPORADAS_OBJETIVO[cursor.temporadaIdx];

      let pendientes = cursor.pendientes;
      if (!pendientes) {
        // Mismo mecanismo de reintento que usan eventos/estadísticas por partido (ver
        // ESPERAS_REINTENTO_MS) — antes este pedido era el único de todo el archivo sin
        // reintentos, y un fallo transitorio acá se interpretaba como "esta temporada no
        // tiene partidos", saltando la temporada para siempre sin dejar rastro.
        const r = await pedirConReintento(`${BASE_URL_AMERICANO}/games?league=${LIGA_NFL}&season=${temporada}`, headers);
        if (r.error) {
          errores.push(`temporada ${temporada} (lista de partidos): ${r.error}`);
          paraColaRevision.push({ gameId: `temporada-${temporada}`, temporada, parte: "lista-temporada", error: r.error });
          // No avanzamos el cursor ni marcamos pendientes=[] — eso es lo que hacía que la
          // temporada se diera por terminada en silencio. Cortamos la corrida acá: la
          // próxima corrida (cron, cada 3 minutos) vuelve a intentar la MISMA temporada.
          cortarPorFalloListaTemporada = true;
          break;
        }
        // Si esta temporada había quedado anotada en la cola de revisión por un fallo
        // anterior de este mismo pedido, ya se resolvió — la sacamos. Si nunca estuvo
        // anotada, quitarDeColaRevisionNFL no hace nada (no hay error en tocar una entrada
        // que no existe).
        limpiezaColaListaTemporada.push({ gameId: `temporada-${temporada}`, parte: "lista-temporada" });
        const indiceExistente = (await store.get(claveNflIndiceTemporada(temporada), { type: "json" }).catch(() => null)) || [];
        const yaGuardados = new Set(indiceExistente.map(e => e.gameId));
        pendientes = (r.response || [])
          .filter(g => g.game && g.game.status && STATUS_FINALIZADOS_AMERICANO.includes(g.game.status.short))
          .filter(g => ETAPAS_OBJETIVO.includes(g.game.stage)) // afuera la pretemporada
          // Filtra los partidos que ya están guardados — así, si el cursor se reinicia
          // para reconciliar (?reconciliar=1), no se vuelve a pedir eventos/estadísticas
          // de partidos que ya se guardaron bien antes; se procesan solo los que faltan.
          .filter(g => !yaGuardados.has(g.game.id));
      }

      if (pendientes.length) {
        const cupo = TOPE_POR_CORRIDA - procesadosCupo;
        const lote = pendientes.splice(0, cupo);
        for (let i = 0; i < lote.length; i += GRUPOS_SIMULTANEOS) {
          const grupo = lote.slice(i, i + GRUPOS_SIMULTANEOS);
          await Promise.all(grupo.map(async juego => {
            const gameId = juego.game.id;
            const [eventos, teams, players] = await Promise.all([
              pedirConReintento(`${BASE_URL_AMERICANO}/games/events?id=${gameId}`, headers),
              pedirConReintento(`${BASE_URL_AMERICANO}/games/statistics/teams?id=${gameId}`, headers),
              pedirConReintento(`${BASE_URL_AMERICANO}/games/statistics/players?id=${gameId}`, headers)
            ]);
            if (eventos.error) { errores.push(`partido ${gameId} eventos: ${eventos.error}`); paraColaRevision.push({ gameId, temporada, parte: "eventos", error: eventos.error }); }
            if (teams.error) { errores.push(`partido ${gameId} estadisticasEquipos: ${teams.error}`); paraColaRevision.push({ gameId, temporada, parte: "estadisticasEquipos", error: teams.error }); }
            if (players.error) { errores.push(`partido ${gameId} estadisticasJugadores: ${players.error}`); paraColaRevision.push({ gameId, temporada, parte: "estadisticasJugadores", error: players.error }); }
            partidosFusionados.push(fusionarPartido(juego, eventos.response, teams.response, players.response));
          }));
        }
        procesadosCupo += lote.length;
      }

      if (!pendientes.length) {
        cursor.temporadaIdx++;
        if (cursor.temporadaIdx >= TEMPORADAS_OBJETIVO.length) cursor.terminado = true;
        cursor.pendientes = null;
      } else {
        cursor.pendientes = pendientes;
      }
    }

    const resultado = await paso("guardar-lote", guardarLotePartidosNFL(store, partidosFusionados));
    await paso("set-cursor", store.setJSON("backfill-nfl:cursor", cursor));
    await paso("cola-agregar", agregarAColaRevisionNFL(store, paraColaRevision));
    await paso("cola-limpiar-lista-temporada", quitarDeColaRevisionNFL(store, limpiezaColaListaTemporada));

    return responder(200, {
      ...resultado,
      errores,
      colaRevisionNueva: paraColaRevision.length,
      corridaCortadaPorFalloListaTemporada: cortarPorFalloListaTemporada,
      progreso: cursor.terminado ? "terminado" : `temporada ${TEMPORADAS_OBJETIVO[cursor.temporadaIdx]}, quedan ${cursor.pendientes ? cursor.pendientes.length : 0} partidos pendientes de esa temporada`,
      terminado: cursor.terminado
    });
  } catch (err) {
    return responder(502, { error: "Falló la corrida de backfill NFL.", detalle: err.message, paso: err.pasoNFL || null, stack: (err.stack || "").split("\n").slice(0, 5).join(" | ") });
  }
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
