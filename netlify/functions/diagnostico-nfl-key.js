// Diagnóstico puntual, descartable — confirma con un pedido real si la misma
// API_FOOTBALL_KEY que ya usamos para fútbol autentica también contra la API de
// fútbol americano (dominio completamente distinto: v1.american-football.api-sports.io).
// De paso, si autentica, trae un partido real ya jugado para ver si el resultado por
// cuarto viene como campo directo.

const BASE_URL = "https://v1.american-football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };

  try {
    // Paso 1: ¿la misma key autentica acá? /leagues es el pedido más liviano posible.
    const respLigas = await fetch(`${BASE_URL}/leagues`, { headers });
    const dataLigas = await respLigas.json();

    const resultado = { autentica: !(dataLigas.errors && Object.keys(dataLigas.errors).length), respuestaLigas: dataLigas };

    // Paso 2 (solo si autenticó): NFL = liga 1, NCAA = liga 2 (confirmado por el
    // usuario). Buscamos un partido real de cada una, temporada 2024, para ver la
    // forma real del objeto y si el resultado por cuarto viene como campo directo.
    if (resultado.autentica) {
      const [respNFL, respNCAA] = await Promise.all([
        fetch(`${BASE_URL}/games?league=1&season=2024`, { headers }),
        fetch(`${BASE_URL}/games?league=2&season=2024`, { headers })
      ]);
      const [dataNFL, dataNCAA] = await Promise.all([respNFL.json(), respNCAA.json()]);

      resultado.nfl = {
        cantidadPartidos: dataNFL.response ? dataNFL.response.length : 0,
        errores: dataNFL.errors || null,
        primerPartidoCrudo: dataNFL.response ? dataNFL.response[0] || null : null,
        // partido de más adelante en la temporada — más chance de que ya haya terminado,
        // sin asumir todavía qué campo indica el estado
        partidoAvanzadoCrudo: dataNFL.response ? dataNFL.response[Math.min(50, dataNFL.response.length - 1)] || null : null
      };
      resultado.ncaa = {
        cantidadPartidos: dataNCAA.response ? dataNCAA.response.length : 0,
        errores: dataNCAA.errors || null,
        primerPartidoCrudo: dataNCAA.response ? dataNCAA.response[0] || null : null,
        partidoAvanzadoCrudo: dataNCAA.response ? dataNCAA.response[Math.min(50, dataNCAA.response.length - 1)] || null : null
      };
    }

    return { statusCode: 200, headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(resultado, null, 2) };
  } catch (e) {
    return { statusCode: 200, body: JSON.stringify({ error: e.message }) };
  }
};
