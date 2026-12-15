// Función programada (corre sola, sin que nadie abra la app) que escanea diariamente
// las 48 competiciones acordadas (ver LIGAS_A_ESCANEAR en lib/arbitros-comun.js) y va guardando el historial de partidos (tarjetas
// amarillas, rojas y faltas) de CADA árbitro que dirige en ellas — no solo los argentinos.
//
// No depende de que el usuario abra ningún partido — corre por su cuenta todos los días.

const { getStore, connectLambda } = require("@netlify/blobs");
const { LIGAS_A_ESCANEAR, guardarLote, conCharsetUTF8 } = require("./lib/arbitros-comun");

const BASE_URL = "https://v3.football.api-sports.io";

async function handlerInterno(event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) {
    return { statusCode: 500, body: JSON.stringify({ error: "Falta configurar API_FOOTBALL_KEY." }) };
  }
  const headers = { "x-apisports-key": API_KEY };
  const store = getStore("arbitros");

  // Ventana de 3 días hacia atrás: cubre el caso normal (ayer) y da margen si la función
  // no llegó a correr algún día, o si un partido quedó del lado equivocado de un huso horario.
  const fechas = [];
  for (let i = 1; i <= 3; i++) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - i);
    fechas.push(d.toISOString().slice(0, 10));
  }

  const errores = [];
  // Juntamos TODOS los partidos de la corrida acá, y recién guardamos una sola vez al final
  // (ver guardarLote): si guardáramos lote por lote, un mismo árbitro que aparezca en dos
  // lotes distintos de la misma corrida podría hacernos releer su historial después de
  // haberlo escrito momentos antes — justo lo que evita el guardado de una sola pasada.
  const todosLosPartidos = [];

  for (const fecha of fechas) {
    try {
      const resp = await fetch(
        `${BASE_URL}/fixtures?date=${fecha}&timezone=America/Argentina/Buenos_Aires`,
        { headers }
      );
      const data = await resp.json();
      if (data.errors && Object.keys(data.errors).length) {
        errores.push(`fixtures ${fecha}: ${JSON.stringify(data.errors)}`);
        continue;
      }

      const candidatos = (data.response || []).filter(f =>
        LIGAS_A_ESCANEAR.includes(f.league.id) &&
        f.fixture.status.short === "FT"
      );
      if (!candidatos.length) continue;

      const ids = candidatos.map(f => f.fixture.id);
      for (let i = 0; i < ids.length; i += 20) {
        const lote = ids.slice(i, i + 20);
        const respStats = await fetch(`${BASE_URL}/fixtures?ids=${lote.join("-")}`, { headers });
        const dataStats = await respStats.json();
        if (dataStats.errors && Object.keys(dataStats.errors).length) {
          errores.push(`stats ${fecha}: ${JSON.stringify(dataStats.errors)}`);
          continue;
        }
        todosLosPartidos.push(...(dataStats.response || []));
      }
    } catch (e) {
      errores.push(`${fecha}: ${e.message}`);
    }
  }

  const { procesados, nuevos } = await guardarLote(store, todosLosPartidos);

  return { statusCode: 200, body: JSON.stringify({ procesados, nuevos, errores }) };
};

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
