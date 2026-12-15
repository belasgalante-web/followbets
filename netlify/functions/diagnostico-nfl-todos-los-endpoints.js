// Diagnóstico puntual, descartable — para UN partido de fútbol americano (NFL/NCAA), pega
// contra TODOS los endpoints de la API que tienen sentido para esa ficha (v1.american-football
// .api-sports.io) y devuelve cada respuesta cruda, tal cual la manda la API, agrupada por
// endpoint. Sirve para ver de una sola vez qué trae cada uno antes de decidir si conviene
// usarlo en la app (esto NO llama a nada que ya use el frontend — es solo para explorar).
//
// Uso:
//   ?fecha=2023-09-10&season=2023&liga=1        (por default, elige el primer partido del día)
//   ?id=12345                                    (si ya conocés el id de un partido puntual, se
//                                                  salta el paso de buscar por fecha)
//
// Esto hace ~10 pedidos en una sola llamada, contra los 7.500/día que da el plan Pro — no es
// problema llamarla varias veces. Si algún endpoint no existe para este producto/plan, la API
// contesta con un error legible en vez de romper — se guarda tal cual en "errores" de ese
// endpoint, no frena al resto.

const BASE_URL = "https://v1.american-football.api-sports.io";

function extraerErrores(data) {
  if (!data || !data.errors) return null;
  if (Array.isArray(data.errors)) return data.errors.length ? data.errors : null;
  if (typeof data.errors === "object") return Object.keys(data.errors).length ? data.errors : null;
  return null;
}

async function pedir(headers, ruta) {
  try {
    const resp = await fetch(`${BASE_URL}${ruta}`, { headers });
    const data = await resp.json();
    return {
      ruta,
      cantidad: Array.isArray(data.response) ? data.response.length : (data.response ? 1 : 0),
      errores: extraerErrores(data),
      crudo: data.response ?? null
    };
  } catch (e) {
    return { ruta, cantidad: 0, errores: [e.message], crudo: null };
  }
}

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};

  try {
    let gameId = p.id || null;
    let liga = p.liga || "1";
    let season = p.season || "2023";
    let equipoLocalId = null, equipoVisitanteId = null;
    let partidoElegido = null;

    if (!gameId) {
      const fecha = p.fecha || "2023-09-10";
      const busqueda = await pedir(headers, `/games?date=${fecha}&league=${liga}&season=${season}`);
      if (busqueda.errores) return { statusCode: 200, body: JSON.stringify({ error: "No se pudo buscar partidos por fecha.", detalle: busqueda }, null, 2) };
      if (!busqueda.crudo || !busqueda.crudo.length) return { statusCode: 200, body: JSON.stringify({ error: "No hay partidos esa fecha/liga/temporada.", pedido: { fecha, liga, season } }, null, 2) };
      partidoElegido = busqueda.crudo[0];
      gameId = partidoElegido.game.id;
    } else {
      const detalle = await pedir(headers, `/games?id=${gameId}`);
      partidoElegido = detalle.crudo && detalle.crudo[0];
    }

    if (partidoElegido) {
      liga = partidoElegido.league ? partidoElegido.league.id : liga;
      season = partidoElegido.league ? partidoElegido.league.season : season;
      equipoLocalId = partidoElegido.teams && partidoElegido.teams.home && partidoElegido.teams.home.id;
      equipoVisitanteId = partidoElegido.teams && partidoElegido.teams.away && partidoElegido.teams.away.id;
    }

    // Todos los endpoints con sentido para la ficha de ESTE partido, en paralelo.
    const pedidos = {
      juego: pedir(headers, `/games?id=${gameId}`),
      eventos: pedir(headers, `/games/events?id=${gameId}`),
      estadisticasEquipos: pedir(headers, `/games/statistics/teams?id=${gameId}`),
      estadisticasJugadores: pedir(headers, `/games/statistics/players?id=${gameId}`),
      lesionados: pedir(headers, `/injuries?game=${gameId}`),
      cuotasDelPartido: pedir(headers, `/odds?game=${gameId}`),
      casasDeApuestas: pedir(headers, `/odds/bookmakers`),
      tiposDeApuesta: pedir(headers, `/odds/bets`),
      tablaDePosiciones: (liga && season) ? pedir(headers, `/standings?league=${liga}&season=${season}`) : null,
      estadisticasTemporadaLocal: (equipoLocalId && liga && season) ? pedir(headers, `/teams/statistics?team=${equipoLocalId}&season=${season}&league=${liga}`) : null,
      plantelLocal: (equipoLocalId && season) ? pedir(headers, `/players?team=${equipoLocalId}&season=${season}`) : null
    };

    const claves = Object.keys(pedidos).filter(k => pedidos[k] !== null);
    const resultados = {};
    await Promise.all(claves.map(async k => { resultados[k] = await pedidos[k]; }));

    const resumen = {};
    claves.forEach(k => {
      resumen[k] = resultados[k].errores ? `ERROR: ${JSON.stringify(resultados[k].errores)}` : `OK (${resultados[k].cantidad} item/s)`;
    });

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        partido: { gameId, liga, season, equipoLocalId, equipoVisitanteId },
        resumen,
        crudo: resultados
      }, null, 2)
    };
  } catch (e) {
    return { statusCode: 200, body: JSON.stringify({ error: e.message }) };
  }
};
