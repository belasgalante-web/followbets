// Diagnóstico puntual, descartable — confirma si a un evento de touchdown le falta el
// jugador en la respuesta CRUDA de la API (dato faltante del proveedor) o si viene y de
// alguna forma no estamos usándolo bien.
//
// Uso: ?equipo1=Temple&equipo2=Army&fecha=2026-09-25   (fecha opcional, por defecto hoy)
// Busca el partido solo, sin necesitar el id. Gasta hasta 2 pedidos del plan.

const BASE_URL_AMERICANO = "https://v1.american-football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return salida({ error: "Falta API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  if (!p.equipo1 || !p.equipo2) return salida({ error: "Pasá equipo1=Nombre&equipo2=Nombre." });
  const fecha = p.fecha || new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });

  try {
    const dia = await (await fetch(`${BASE_URL_AMERICANO}/games?date=${fecha}&timezone=America/Argentina/Buenos_Aires`, { headers })).json();
    const e1 = p.equipo1.toLowerCase(), e2 = p.equipo2.toLowerCase();
    const match = (dia.response || []).find(g => {
      const h = g.teams.home.name.toLowerCase(), a = g.teams.away.name.toLowerCase();
      return (h.includes(e1) && a.includes(e2)) || (h.includes(e2) && a.includes(e1));
    });
    if (!match) return salida({ error: "No encontré ese partido en esa fecha.", fecha, partidosDelDia: (dia.response || []).map(g => `${g.teams.home.name} vs ${g.teams.away.name}`) });

    const id = match.game.id;
    const resp = await fetch(`${BASE_URL_AMERICANO}/games/events?id=${id}`, { headers });
    const data = await resp.json();
    const eventos = data.response || [];
    return salida({
      partido: `${match.teams.home.name} vs ${match.teams.away.name}`,
      fixtureId: id,
      cantidadEventos: eventos.length,
      errores: data.errors && Object.keys(data.errors).length ? data.errors : null,
      eventosSinJugador: eventos.filter(e => !e.player || !e.player.name).map(e => ({ type: e.type, comment: e.comment, quarter: e.quarter, minute: e.minute, team: e.team && e.team.name, player_crudo: e.player })),
      todosLosEventos: eventos
    });
  } catch (e) {
    return salida({ error: e.message });
  }
};

function salida(obj) {
  return { statusCode: 200, headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(obj, null, 2) };
}
