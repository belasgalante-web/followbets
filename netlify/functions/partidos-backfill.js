// Carga histórica única: recorre las 4 ligas objetivo desde el 1/1/2025 hasta hoy, y
// guarda cada partido completo (estadísticas, jugadores, eventos, árbitro) — igual que
// partidos-scan.js pero mirando para atrás en vez de escanear el día anterior.
//
// Mismo mecanismo de cursor que arbitros-backfill.js: avanza de a un puñado de partidos
// por corrida y guarda en qué quedó, porque toda la temporada no entra en una sola
// ejecución. Programada para dispararse sola cada pocos minutos hasta terminar.

const { getStore, connectLambda } = require("@netlify/blobs");
const { LIGAS_OBJETIVO, TEMPORADAS_OBJETIVO, guardarLotePartidos } = require("./lib/partidos-comun");

const BASE_URL = "https://v3.football.api-sports.io";
const FECHA_DESDE = new Date("2025-01-01T00:00:00Z");
const TOPE_POR_CORRIDA = 15; // bajado de nuevo (60 -> 40 -> 15): si Netlify corta la función por tiempo, ni el try/catch salva la corrida — hay que hacer menos por vez, no manejar mejor el error

exports.handler = async function (event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) {
    return responder(500, { error: "Falta configurar API_FOOTBALL_KEY." });
  }
  const headers = { "x-apisports-key": API_KEY };
  const store = getStore("partidos-completos");

  try {
    let cursor = await store.get("backfill:cursor", { type: "json" });
    if (!cursor) cursor = { ligaIdx: 0, temporadaIdx: 0, pendientes: null, terminado: false };

    // Si el cursor quedó marcado "terminado" de una corrida anterior, pero la lista de
    // ligas objetivo creció desde entonces (se agregaron ligas nuevas), el índice donde
    // se había quedado sigue siendo válido en la lista nueva — solo hay que reanudar
    // desde ahí, no asumir que no queda nada por hacer.
    if (cursor.terminado && cursor.ligaIdx < LIGAS_OBJETIVO.length) {
      cursor.terminado = false;
      cursor.temporadaIdx = 0;
      cursor.pendientes = null;
    }

    if (cursor.terminado) {
      return responder(200, { mensaje: "Backfill ya terminado, no hay nada más para hacer." });
    }

    let procesadosCupo = 0;
    const errores = [];
    const todosLosPartidos = [];

    while (procesadosCupo < TOPE_POR_CORRIDA && !cursor.terminado) {
      const ligaId = LIGAS_OBJETIVO[cursor.ligaIdx];
      const temporada = TEMPORADAS_OBJETIVO[cursor.temporadaIdx];

      let pendientes = cursor.pendientes;
      if (!pendientes) {
        try {
          const resp = await fetch(`${BASE_URL}/fixtures?league=${ligaId}&season=${temporada}`, { headers });
          const data = await resp.json();
          if (data.errors && Object.keys(data.errors).length) {
            errores.push(`liga ${ligaId} temporada ${temporada}: ${JSON.stringify(data.errors)}`);
            pendientes = [];
          } else {
            pendientes = (data.response || [])
              .filter(f => ["FT", "AET", "PEN"].includes(f.fixture.status.short) && new Date(f.fixture.date) >= FECHA_DESDE)
              .map(f => f.fixture.id);
          }
        } catch (e) {
          errores.push(`liga ${ligaId} temporada ${temporada}: ${e.message}`);
          pendientes = [];
        }
      }

      if (pendientes.length) {
        const cupo = TOPE_POR_CORRIDA - procesadosCupo;
        const lote = pendientes.splice(0, Math.min(20, cupo));
        try {
          const respStats = await fetch(`${BASE_URL}/fixtures?ids=${lote.join("-")}`, { headers });
          const dataStats = await respStats.json();
          if (dataStats.errors && Object.keys(dataStats.errors).length) {
            errores.push(`stats liga ${ligaId} temporada ${temporada}: ${JSON.stringify(dataStats.errors)}`);
          } else {
            todosLosPartidos.push(...(dataStats.response || []));
          }
        } catch (e) {
          errores.push(`stats liga ${ligaId} temporada ${temporada}: ${e.message}`);
        }
        procesadosCupo += lote.length;
      }

      if (!pendientes.length) {
        cursor.temporadaIdx++;
        if (cursor.temporadaIdx >= TEMPORADAS_OBJETIVO.length) {
          cursor.temporadaIdx = 0;
          cursor.ligaIdx++;
        }
        if (cursor.ligaIdx >= LIGAS_OBJETIVO.length) {
          cursor.terminado = true;
        }
        cursor.pendientes = null;
      } else {
        cursor.pendientes = pendientes;
      }
    }

    const { procesados, nuevos } = await guardarLotePartidos(store, todosLosPartidos);
    await store.setJSON("backfill:cursor", cursor);

    return {
      statusCode: 200,
      body: JSON.stringify({
        procesados, nuevos, errores,
        progreso: `liga ${cursor.ligaIdx + 1}/${LIGAS_OBJETIVO.length}`,
        terminado: cursor.terminado
      })
    };
  } catch (err) {
    // Antes, un error acá tiraba abajo la función entera sin respuesta legible (la
    // página en blanco que viste). Ahora, sea lo que sea que haya fallado, se ve.
    return responder(502, { error: "Falló la corrida de backfill.", detalle: err.message });
  }
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
