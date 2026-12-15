// Función programada — corre UNA VEZ POR SEMANA, los martes al mediodía (hora Argentina),
// el día siguiente al último partido de la jornada (los "Monday Night Football" cierran la
// semana), así cualquier trade/fichaje de la ventana semanal ya está reflejado.
//
// Trae el plantel de cada equipo NFL vía /players?team=X&season=Y (endpoint separado de
// /games/statistics/players que ya usa nfl-backfill.js) y guarda la posición real (QB, WR,
// LB, etc.), dorsal, altura, peso, universidad y experiencia en jugador-perfil:{playerId} —
// ver guardarPerfilesJugadorNFL en lib/nfl-historico.js. Es un dato del JUGADOR: un trade a
// mitad de temporada no borra la posición, solo hace que este scan lo vea en otro equipo la
// próxima corrida.
//
// Costo: 32 equipos NFL × 1 pedido cada uno = 32 pedidos/semana (~4.6/día en promedio) —
// insignificante frente a la cuota diaria del plan Pro. No depende de usuarios ni de partidos
// en vivo, corre una sola vez por semana sea cual sea la cantidad de gente usando la app.
//
// De dónde saca los 32 equipos: NO le pide la lista a la API (search-team-americano ya
// confirmó que /teams?league= no es confiable para americano) — lee las claves equipo:{id}
// que ya existen en el store "nfl-historico" (las creó nfl-backfill.js a partir de los
// partidos reales). Cubre cualquier equipo que haya jugado al menos un partido guardado.

const { getStore, connectLambda } = require("@netlify/blobs");
const { guardarPerfilesJugadorNFL } = require("./lib/nfl-historico");

const BASE_URL_AMERICANO = "https://v1.american-football.api-sports.io";
const CONCURRENCIA_MAXIMA = 8;
const ESPERAS_REINTENTO_MS = [400, 800, 1600];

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

async function ejecutarConLimite(items, limite, fn) {
  let indice = 0;
  async function trabajador() {
    while (indice < items.length) {
      const miIndice = indice++;
      await fn(items[miIndice], miIndice);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limite, items.length) }, trabajador));
}

exports.handler = async function (event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return responder(500, { error: "Falta configurar API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const store = getStore("nfl-historico");
  // Netlify, en una función programada, no muestra el cuerpo de la respuesta en el panel de
  // "Run now" — solo duración y memoria. Mismo patrón que ya usa predictor-log-diario: se
  // guarda "qué pasó" en Blobs y se lee después desde predictor-backtest-diagnostico.js, en
  // vez de depender de leer el log de Netlify.
  const storeDiag = getStore("backtest-diagnostico");
  const bitacora = async (datos) => {
    try { await storeDiag.setJSON("ultima-corrida-nfl-roster-scan", { timestamp: new Date().toISOString(), ...datos }); } catch (e) { /* nunca debe tumbar nada */ }
  };

  try {
    let claves = [];
    let cursorPagina;
    do {
      const pagina = await store.list({ prefix: "equipo:", cursor: cursorPagina });
      claves.push(...pagina.blobs.map(b => b.key));
      cursorPagina = pagina.cursor;
    } while (cursorPagina);
    const teamIds = claves.map(k => k.replace("equipo:", ""));

    if (!teamIds.length) {
      return responder(200, { mensaje: "No hay ningún equipo guardado todavía (nfl-backfill.js no corrió lo suficiente)." });
    }

    // Temporada NFL = año calendario en que arranca (mismo criterio que ya usa football.js).
    // Entre enero y la pretemporada de agosto la temporada "actual" en curso todavía es la
    // del año anterior — si el plantel del año en curso viene vacío, se reintenta con el
    // año anterior antes de darlo por sin datos.
    const anioActual = new Date().getFullYear();

    const errores = [];
    const jugadoresTotales = [];
    let equiposConDatos = 0;

    await ejecutarConLimite(teamIds, CONCURRENCIA_MAXIMA, async (teamId) => {
      let r = await pedirConReintento(`${BASE_URL_AMERICANO}/players?team=${teamId}&season=${anioActual}`, headers);
      if ((!r.response || !r.response.length) && !r.error) {
        r = await pedirConReintento(`${BASE_URL_AMERICANO}/players?team=${teamId}&season=${anioActual - 1}`, headers);
      }
      if (r.error) {
        errores.push(`equipo ${teamId}: ${r.error}`);
        return;
      }
      if (r.response && r.response.length) {
        equiposConDatos++;
        jugadoresTotales.push(...r.response);
      }
    });

    const resultado = await guardarPerfilesJugadorNFL(store, jugadoresTotales);

    const salida = {
      equiposEscaneados: teamIds.length,
      equiposConDatos,
      jugadoresActualizados: resultado.actualizados,
      errores
    };
    await bitacora(salida);
    return responder(200, salida);
  } catch (err) {
    await bitacora({ error: "Falló el scan de plantel NFL.", detalle: err.message });
    return responder(502, { error: "Falló el scan de plantel NFL.", detalle: err.message });
  }
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
