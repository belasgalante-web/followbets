// Diagnóstico puntual, descartable — muestra la forma REAL de lo que devuelve la API de
// fútbol americano para un partido (eventos, estadísticas de equipo y de jugadores).
// Uso: ?id=17377                              (id real del partido en la API)
//      ?equipo1=Green Bay&equipo2=Atlanta     (busca por nombre, sin necesitar el id)
// Sin nada: busca el primer partido terminado de ayer (hora Argentina). Con equipo1/equipo2
// pero sin fecha, prueba ayer, hoy y anteayer (hora Argentina) hasta encontrar el cruce —
// cubre el caso de un partido nocturno que en UTC cae del otro lado de la medianoche.
// Gasta hasta 4-5 pedidos del plan.

const BASE_URL = "https://v1.american-football.api-sports.io";
const TZ = "America/Argentina/Buenos_Aires";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return salida({ error: "Falta API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};

  const pedir = async ruta => (await fetch(`${BASE_URL}${ruta}`, { headers })).json();
  const recortar = (obj, max) => {
    if (obj === undefined) return null;
    const txt = JSON.stringify(obj);
    return txt.length > max ? txt.slice(0, max) + "…(recortado)" : obj;
  };
  const fechaHaceNDias = n => {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return d.toLocaleDateString("en-CA", { timeZone: TZ });
  };

  try {
    let id = p.id;
    let elegido = null;
    if (!id) {
      if (p.equipo1 && p.equipo2) {
        // Búsqueda directa por el historial del equipo, no por fecha adivinada — más
        // confiable (confirmado: adivinar la fecha falló para un partido real que sí existe).
        const e1 = p.equipo1.toLowerCase(), e2 = p.equipo2.toLowerCase();
        const busqueda = await pedir(`/teams?search=${encodeURIComponent(p.equipo1)}`);
        const equipo = (busqueda.response || []).map(it => it.team || it)[0];
        if (!equipo) return salida({ error: `No encontré ningún equipo que coincida con "${p.equipo1}".` });

        const anio = new Date().getFullYear();
        const [actual, anterior] = await Promise.all([
          pedir(`/games?team=${equipo.id}&season=${anio}`),
          pedir(`/games?team=${equipo.id}&season=${anio - 1}`)
        ]);
        const todos = [...(actual.response || []), ...(anterior.response || [])];
        const match = todos.find(g => {
          if (!g.teams || !g.teams.home || !g.teams.away || !g.teams.home.name || !g.teams.away.name) return false;
          const h = g.teams.home.name.toLowerCase(), a = g.teams.away.name.toLowerCase();
          return (h.includes(e2) || a.includes(e2));
        });
        if (!match) {
          return salida({
            error: `Encontré a "${equipo.name}", pero ninguno de sus partidos de ${anio}/${anio - 1} es contra un rival que coincida con "${p.equipo2}".`,
            equipoEncontrado: equipo.name,
            partidosDeEseEquipo: todos.map(g => `${g.teams.home.name} vs ${g.teams.away.name} (${g.game.date.date}, ${g.game.status.short})`)
          });
        }
        elegido = match;
      } else {
        const fecha = p.fecha || fechaHaceNDias(1);
        const dia = await pedir(`/games?date=${fecha}&timezone=${TZ}`);
        const lista = dia.response || [];
        elegido = lista.find(g => g.game && ["FT", "AOT"].includes(g.game.status.short)) || lista[0];
        if (!elegido) return salida({ error: "No se encontró ningún partido para esa fecha.", fecha, errores: dia.errors || null });
      }
      id = elegido.game.id;
    }

    const [juego, eventos, equipos, jugadores] = await Promise.all([
      pedir(`/games?id=${id}`),
      pedir(`/games/events?id=${id}`),
      pedir(`/games/statistics/teams?id=${id}`),
      pedir(`/games/statistics/players?id=${id}`)
    ]);

    // Para jugadores: en vez de volcar todo, listamos grupos y nombres de estadística
    // (que es lo que necesita el código para encontrar cada métrica).
    const gruposJugadores = {};
    (jugadores.response || []).forEach(eq => {
      (eq.groups || []).forEach(gr => {
        const clave = gr.name;
        gruposJugadores[clave] = gruposJugadores[clave] || { jugadores: 0, estadisticas: new Set(), ejemplo: null };
        (gr.players || []).forEach(pl => {
          gruposJugadores[clave].jugadores++;
          (pl.statistics || []).forEach(st => gruposJugadores[clave].estadisticas.add(st.name));
          if (!gruposJugadores[clave].ejemplo) gruposJugadores[clave].ejemplo = pl;
        });
      });
    });
    Object.values(gruposJugadores).forEach(g => { g.estadisticas = [...g.estadisticas]; });

    return salida({
      id,
      partido: recortar((juego.response || [])[0], 2500),
      eventos: { cantidad: (eventos.response || []).length, errores: eventos.errors || null, tipos: [...new Set((eventos.response || []).map(e => e.type))], muestra: (eventos.response || []).slice(0, 4) },
      equipos: { cantidad: (equipos.response || []).length, errores: equipos.errors || null, muestra: recortar((equipos.response || [])[0], 4000) },
      jugadores: { cantidad: (jugadores.response || []).length, errores: jugadores.errors || null, grupos: gruposJugadores }
    });
  } catch (e) {
    return salida({ error: e.message });
  }
};

function salida(obj) {
  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(obj, null, 2)
  };
}
