// Diagnóstico puntual, descartable — confirma que los parámetros &last= y &h2h= funcionan
// igual en la API de fútbol americano que en la de fútbol (de ahí se copió el patrón, sin
// haberlo probado todavía contra datos reales de este deporte).
//
// Uso: ?team1=Green Bay Packers&team2=Chicago Bears   (nombres parciales, alcanza con parte)
// Sin parámetros, usa Kansas City Chiefs / Buffalo Bills.
// Gasta hasta 4 pedidos del plan.

const BASE_URL = "https://v1.american-football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return salida({ error: "Falta API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  const nombre1 = p.team1 || "Kansas City";
  const nombre2 = p.team2 || "Buffalo";

  const pedir = async ruta => {
    const resp = await fetch(`${BASE_URL}${ruta}`, { headers });
    return { status: resp.status, data: await resp.json() };
  };
  const resumenErrores = data => {
    if (!data || !data.errors) return null;
    if (Array.isArray(data.errors)) return data.errors.length ? data.errors : null;
    return Object.keys(data.errors).length ? data.errors : null;
  };

  try {
    const [b1, b2] = await Promise.all([
      pedir(`/teams?search=${encodeURIComponent(nombre1)}`),
      pedir(`/teams?search=${encodeURIComponent(nombre2)}`)
    ]);
    const equipo1 = (b1.data.response || [])[0], equipo2 = (b2.data.response || [])[0];
    if (!equipo1 || !equipo2) {
      return salida({ error: "No se encontró alguno de los dos equipos.", equipo1: equipo1 || null, equipo2: equipo2 || null, erroresBusqueda: [resumenErrores(b1.data), resumenErrores(b2.data)] });
    }

    const [rTeamLast, rH2h] = await Promise.all([
      pedir(`/games?team=${equipo1.id}&last=6`),
      pedir(`/games?h2h=${equipo1.id}-${equipo2.id}&last=10`)
    ]);

    const resumenPartido = g => ({
      id: g.game.id, fecha: g.game.date.date, estado: g.game.status.short,
      local: g.teams.home.name, visitante: g.teams.away.name,
      marcador: g.scores ? `${g.scores.home.total}-${g.scores.away.total}` : null
    });

    return salida({
      equipo1: { id: equipo1.id, name: equipo1.name },
      equipo2: { id: equipo2.id, name: equipo2.name },
      team_last: {
        errores: resumenErrores(rTeamLast.data),
        cantidad: (rTeamLast.data.response || []).length,
        respeta_el_last_pedido: (rTeamLast.data.response || []).length <= 6,
        muestra: (rTeamLast.data.response || []).slice(0, 3).map(resumenPartido)
      },
      h2h: {
        errores: resumenErrores(rH2h.data),
        cantidad: (rH2h.data.response || []).length,
        muestra: (rH2h.data.response || []).slice(0, 5).map(resumenPartido)
      }
    });
  } catch (e) {
    return salida({ error: e.message });
  }
};

function salida(obj) {
  return { statusCode: 200, headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(obj, null, 2) };
}
