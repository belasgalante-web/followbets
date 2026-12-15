// Lógica compartida para reprocesar la cola de revisión NFL (cola-revision-nfl) — partes
// de partidos (eventos/estadisticasEquipos/estadisticasJugadores) y listas de temporada
// que agotaron los reintentos en su momento. La usan DOS funciones:
//   - nfl-backfill-admin.js (?reprocesarCola=1): disparo manual, sin cron.
//   - nfl-cola-revision-avanzar.js: cron propio, la va vaciando sola sin que nadie tenga
//     que acordarse de abrir un link — pensado para que un fallo transitorio (o el reset
//     diario de cuota de la API) se autorepare en minutos, no que quede ahí hasta que
//     alguien lo note.
//
// Entradas "lista-temporada": antes quedaban en la cola para siempre, porque ni
// reprocesarCola ni el cron de nfl-backfill.js las limpiaban una vez resueltas (el cron
// deja de intentar en cuanto el cursor pasa esa temporada por terminado, y reprocesarCola
// las saltaba explícitamente). Acá se tratan igual que cualquier otra: se reintenta el
// mismo pedido (la lista de partidos de esa temporada) y, si ahora funciona, se saca de la
// cola sin hacer nada más — la temporada ya se terminó de procesar en su momento (si no,
// el cursor no estaría en terminado para ella), así que un reintento exitoso acá es solo
// una confirmación de que el pedido ya no falla, no dispara un reproceso de la temporada.

const {
  LIGA_NFL, claveNflPartido, claveColaRevisionNFL, guardarLotePartidosNFL,
  agregarAColaRevisionNFL, quitarDeColaRevisionNFL
} = require("./nfl-historico");

const BASE_URL_AMERICANO = "https://v1.american-football.api-sports.io";
const ESPERAS_REINTENTO_MS = [400, 800, 1600, 3200];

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

// tope: cuántas entradas de la cola intentar en esta corrida. Cada entrada que TODAVÍA
// falla puede tardar hasta ~6s (agota los 5 intentos de pedirConReintento) — con un cron
// automático conviene un tope chico para no acercarse al límite de tiempo de ejecución de
// Netlify si la cola tiene muchas entradas fallando de verdad (ej. cuota agotada).
async function reprocesarColaNFL(store, headers, tope) {
  const cola = (await store.get(claveColaRevisionNFL(), { type: "json" }).catch(() => null)) || [];
  const aIntentar = cola.slice(0, tope);
  const resueltos = [];
  const siguenFallando = [];
  const documentosAActualizar = new Map(); // gameId -> partido fusionado con la parte recuperada

  for (const entrada of aIntentar) {
    if (entrada.parte === "lista-temporada") {
      const r = await pedirConReintento(`${BASE_URL_AMERICANO}/games?league=${LIGA_NFL}&season=${entrada.temporada}`, headers);
      if (r.error) { siguenFallando.push({ ...entrada, error: r.error }); continue; }
      resueltos.push({ gameId: entrada.gameId, parte: entrada.parte });
      continue;
    }

    const rutas = {
      eventos: `${BASE_URL_AMERICANO}/games/events?id=${entrada.gameId}`,
      estadisticasEquipos: `${BASE_URL_AMERICANO}/games/statistics/teams?id=${entrada.gameId}`,
      estadisticasJugadores: `${BASE_URL_AMERICANO}/games/statistics/players?id=${entrada.gameId}`
    };
    const r = await pedirConReintento(rutas[entrada.parte], headers);
    if (r.error) {
      siguenFallando.push({ ...entrada, error: r.error });
      continue;
    }
    resueltos.push({ gameId: entrada.gameId, parte: entrada.parte });
    let doc = documentosAActualizar.get(entrada.gameId);
    if (!doc) {
      doc = await store.get(claveNflPartido(entrada.gameId), { type: "json" });
      if (!doc) continue; // el partido ya no está guardado (raro) — nada para actualizar
    }
    doc[entrada.parte] = r.response;
    documentosAActualizar.set(entrada.gameId, doc);
  }

  if (documentosAActualizar.size) await guardarLotePartidosNFL(store, [...documentosAActualizar.values()]);
  await agregarAColaRevisionNFL(store, siguenFallando);
  await quitarDeColaRevisionNFL(store, resueltos);

  return {
    colaAntes: cola.length, intentados: aIntentar.length,
    recuperados: resueltos.length, siguenFallando: siguenFallando.length,
    colaRestante: cola.length - resueltos.length
  };
}

module.exports = { reprocesarColaNFL };
