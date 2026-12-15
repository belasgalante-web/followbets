// Carga histórica única: recorre las 48 competiciones (ver LIGAS_A_ESCANEAR en lib/arbitros-comun.js) desde el 1/1/2025 hasta hoy y va
// guardando el historial de árbitros, igual que arbitros-scan.js pero mirando para atrás
// en vez de escanear el día anterior.
//
// Netlify corta cualquier función que tarde demasiado, y acá estamos hablando de miles de
// partidos — no entra en una sola corrida. Por eso esta función avanza de a un puñado de
// partidos por vez y GUARDA EN QUÉ QUEDÓ (el "cursor") en Netlify Blobs. Está programada
// para dispararse sola cada pocos minutos: cada corrida retoma justo donde dejó la anterior,
// hasta terminar. Una vez terminado, cada corrida siguiente es casi gratis (solo chequea
// el cursor y sale) — no hace falta desactivarla, pero se puede sacar de netlify.toml
// más adelante si se quiere prolijidad.

const { getStore, connectLambda } = require("@netlify/blobs");
const { LIGAS_A_ESCANEAR, guardarLote, conCharsetUTF8 } = require("./lib/arbitros-comun");

const BASE_URL = "https://v3.football.api-sports.io";
const FECHA_DESDE = new Date("2025-01-01T00:00:00Z");

// Probamos estas tres temporadas para cada liga, porque la numeración de "temporada" de
// API-Football varía según la competición: en Argentina y CONMEBOL una temporada es un año
// calendario (2025 = todo 2025), pero en las ligas europeas cubre de agosto a mayo
// (temporada 2024 = agosto 2024 a mayo 2025). Probando 2024/2025/2026 para todas cubrimos
// ambos casos sin tener que adivinar cuál corresponde a cada una — lo que caiga fuera de
// nuestra ventana de fechas se descarta después igual.
const TEMPORADAS = [2024, 2025, 2026];

// Tope conservador de partidos por corrida, para no acercarnos al límite de tiempo de Netlify.
const TOPE_POR_CORRIDA = 60;

async function handlerInterno(event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) {
    return { statusCode: 500, body: JSON.stringify({ error: "Falta configurar API_FOOTBALL_KEY." }) };
  }
  const headers = { "x-apisports-key": API_KEY };
  const store = getStore("arbitros");

  let cursor = await store.get("backfill:cursor", { type: "json" });
  if (!cursor) cursor = { ligaIdx: 0, temporadaIdx: 0, pendientes: null, terminado: false };

  // Si el cursor quedó marcado "terminado" de una corrida anterior, pero la lista de
  // competiciones a escanear creció desde entonces (se agregaron ligas/copas nuevas),
  // el índice donde se había quedado sigue siendo válido en la lista nueva — solo hay
  // que reanudar desde ahí, no asumir que no queda nada por hacer.
  if (cursor.terminado && cursor.ligaIdx < LIGAS_A_ESCANEAR.length) {
    cursor.terminado = false;
    cursor.temporadaIdx = 0;
    cursor.pendientes = null;
  }

  if (cursor.terminado) {
    return { statusCode: 200, body: JSON.stringify({ mensaje: "Backfill ya terminado, no hay nada más para hacer." }) };
  }

  let procesadosCupo = 0;
  const errores = [];
  // Igual que en arbitros-scan.js: juntamos todos los partidos de la corrida acá, y recién
  // guardamos una sola vez al final, para no tener que releer el historial de un árbitro que
  // aparezca en más de un lote dentro de la misma corrida.
  const todosLosPartidos = [];

  while (procesadosCupo < TOPE_POR_CORRIDA && !cursor.terminado) {
    const ligaId = LIGAS_A_ESCANEAR[cursor.ligaIdx];
    const temporada = TEMPORADAS[cursor.temporadaIdx];

    // Si no traíamos ya una lista pendiente de una corrida anterior, pedimos el fixture
    // completo de esta combinación liga+temporada.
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
            .filter(f => f.fixture.status.short === "FT" && new Date(f.fixture.date) >= FECHA_DESDE)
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
      // Terminamos esta combinación liga+temporada: pasamos a la siguiente.
      cursor.temporadaIdx++;
      if (cursor.temporadaIdx >= TEMPORADAS.length) {
        cursor.temporadaIdx = 0;
        cursor.ligaIdx++;
      }
      if (cursor.ligaIdx >= LIGAS_A_ESCANEAR.length) {
        cursor.terminado = true;
      }
      cursor.pendientes = null;
    } else {
      cursor.pendientes = pendientes;
    }
  }

  const { procesados, nuevos } = await guardarLote(store, todosLosPartidos);
  await store.setJSON("backfill:cursor", cursor);

  return {
    statusCode: 200,
    body: JSON.stringify({
      procesados,
      nuevos,
      errores,
      progreso: `liga ${cursor.ligaIdx + 1}/${LIGAS_A_ESCANEAR.length}`,
      terminado: cursor.terminado
    })
  };
};

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
