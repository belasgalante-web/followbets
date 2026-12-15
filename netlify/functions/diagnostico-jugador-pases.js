// Diagnóstico puntual, descartable — confirma el dato CRUDO que manda la API para las
// estadísticas de pases de un jugador puntual en un partido puntual, sin pasar por ningún
// cálculo propio (la ficha de Destacados usa item.statistics[0].passes.accuracy tal cual
// viene, sin ninguna cuenta nuestra en el medio).
//
// Uso: ?fecha=2026-09-19&equipo1=River&equipo2=Huracan&jugador=Vera

const BASE_URL = "https://v3.football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return salida({ error: "Falta API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  if (!p.fecha || !p.equipo1 || !p.equipo2) return salida({ error: "Pasá fecha=YYYY-MM-DD, equipo1=Nombre y equipo2=Nombre." });

  const pedir = async ruta => (await fetch(`${BASE_URL}${ruta}`, { headers })).json();

  try {
    const dia = await pedir(`/fixtures?date=${p.fecha}`);
    const e1 = p.equipo1.toLowerCase(), e2 = p.equipo2.toLowerCase();
    const match = (dia.response || []).find(f => {
      const h = f.teams.home.name.toLowerCase(), a = f.teams.away.name.toLowerCase();
      return (h.includes(e1) && a.includes(e2)) || (h.includes(e2) && a.includes(e1));
    });
    if (!match) return salida({ error: "No encontré ese partido en esa fecha.", partidos_de_ese_dia: (dia.response || []).map(f => `${f.teams.home.name} vs ${f.teams.away.name}`) });

    const detalle = await pedir(`/fixtures?id=${match.fixture.id}`);
    const item = (detalle.response || [])[0];
    if (!item) return salida({ error: "No se pudo traer el detalle del partido." });

    const todos = (item.players || []).flatMap(eq => (eq.players || []).map(j => ({ equipo: eq.team.name, player: j.player, s: j.statistics && j.statistics[0] })));
    const filtro = p.jugador ? p.jugador.toLowerCase() : null;
    const encontrados = filtro ? todos.filter(j => j.player.name.toLowerCase().includes(filtro)) : todos;

    return salida({
      fixtureId: match.fixture.id,
      partido: `${match.teams.home.name} vs ${match.teams.away.name}`,
      cantidadJugadoresConEstadisticas: todos.length,
      jugadores: encontrados.map(j => ({
        nombre: j.player.name, equipo: j.equipo,
        passes_crudo: j.s && j.s.passes,
        tipo_de_accuracy: j.s && j.s.passes ? typeof j.s.passes.accuracy : null,
        games_crudo: j.s && j.s.games
      }))
    });
  } catch (e) {
    return salida({ error: e.message });
  }
};

function salida(obj) {
  return { statusCode: 200, headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(obj, null, 2) };
}
