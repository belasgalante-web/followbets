// Diagnóstico puntual, descartable — para un pick de Tipster que quedó "pendiente" a pesar de
// que el partido ya terminó. Busca el partido por nombre de equipo y fecha, y compara 3 formas
// de pedir sus datos a la API:
//   1) /fixtures?ids=<id>   → el mismo endpoint en lote que usa la app (stats-multi) para
//      resolver picks y apuestas, con UN SOLO id (para ver si el problema es del lote o del
//      partido en sí).
//   2) /fixtures?id=<id>    → el endpoint singular, para comparar.
//   3) /fixtures/statistics?fixture=<id> → el endpoint DEDICADO de estadísticas — si la app
//      está confiando en que las estadísticas vengan incluidas en /fixtures?ids=, y en realidad
//      solo vienen por acá, esa es la causa: no es una falla intermitente, es que ese dato
//      nunca llega adonde la app lo busca.
// También arma un pedido con un id claramente inválido junto al real, para ver si un problema
// puntual en un partido puede arruinar la respuesta de TODO el lote (afecta a otros picks del
// mismo lote de 20, no solo a este).
//
// Uso: /.netlify/functions/diagnostico-pick-pendiente?date=2026-09-20&home=Velez&away=Tigre
// (date/home/away tienen esos valores por defecto). Gasta hasta 5 pedidos del plan.
//
// Extendido 07/11/2026 (apuesta "Ambos: Tarjetas" dada por perdida con tarjetas de los dos
// lados): además muestra, para CADA una de las 3 fuentes, los valores de "Yellow Cards" y
// "Red Cards" de cada equipo (con su id), y la lista de tarjetas de los eventos (jugador,
// equipo, detalle, comentario — para distinguir tarjetas a técnicos). &stats=Corner Kicks,Fouls
// cambia qué estadísticas se comparan.

//
// Extendido 14/12/2026 (apuestas por tiempo): &half=1 agrega /fixtures/statistics?fixture=<id>&half=true
// y devuelve la respuesta CRUDA, para confirmar si la API separa las estadísticas por 1er y 2do
// tiempo (y con qué forma). Ej: ?date=2026-12-12&home=river&away=rosario&half=1

const BASE_URL = "https://v3.football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return salida({ error: "Falta API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  const fecha = p.date || "2026-09-20";
  const home = (p.home || "Velez").toLowerCase();
  const away = (p.away || "Tigre").toLowerCase();
  const tiposStats = (p.stats || "Yellow Cards,Red Cards").split(",").map(x => x.trim()).filter(Boolean);
  // Valores de las estadísticas pedidas, por equipo, tal cual vienen (null incluido).
  const statsPorEquipo = lista => (lista || []).map(e => {
    const fila = { equipoId: e.team && e.team.id, equipo: e.team && e.team.name, cantidadStats: (e.statistics || []).length };
    tiposStats.forEach(t => {
      const st = (e.statistics || []).find(x => x.type === t);
      fila[t] = st ? st.value : "(no viene)";
    });
    return fila;
  });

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
    const dia = await pedir(`/fixtures?date=${fecha}`);
    const erroresDia = resumenErrores(dia.data);
    if (erroresDia) return salida({ error: "No se pudo traer los partidos de esa fecha.", erroresDia });

    const candidatos = (dia.data.response || []).filter(f => {
      const h = f.teams.home.name.toLowerCase(), a = f.teams.away.name.toLowerCase();
      return (h.includes(home) && a.includes(away)) || (h.includes(away) && a.includes(home));
    });
    if (!candidatos.length) {
      return salida({ error: "No se encontró un partido con esos equipos en esa fecha.", fecha, equiposDelDia: (dia.data.response || []).map(f => `${f.teams.home.name} vs ${f.teams.away.name}`) });
    }
    const fx = candidatos[0];
    const id = fx.fixture.id;

    const [bulkSolo, bulkConIdInvalido, singular, statsDedicado] = await Promise.all([
      pedir(`/fixtures?ids=${id}`),
      pedir(`/fixtures?ids=${id}-999999999`),
      pedir(`/fixtures?id=${id}`),
      pedir(`/fixtures/statistics?fixture=${id}`)
    ]);

    const porTiempo = p.half ? await pedir(`/fixtures/statistics?fixture=${id}&half=true`) : null;

    const resumenFixture = (data, statsInline) => {
      const item = (data.response || [])[0];
      return {
        encontrado: !!item,
        status: item ? item.fixture.status.short : null,
        statisticsIncluidas: item ? (statsInline ? (item.statistics || []).length : undefined) : null,
        estadisticas: item ? statsPorEquipo(item.statistics) : null,
        tarjetasEnEventos: item ? (item.events || []).filter(ev => ev.type === "Card").map(ev => ({
          minuto: ev.time && ev.time.elapsed, equipoId: ev.team && ev.team.id, jugador: ev.player && ev.player.name,
          detalle: ev.detail, comentario: ev.comments
        })) : null
      };
    };

    return salida({
      partido: `${fx.teams.home.name} vs ${fx.teams.away.name}`,
      fixtureId: id,
      estado: fx.fixture.status.short,
      marcador: fx.goals,
      localId: fx.teams.home.id, visitanteId: fx.teams.away.id,
      bulk_un_solo_id: { errores: resumenErrores(bulkSolo.data), ...resumenFixture(bulkSolo.data, true) },
      bulk_con_id_invalido_al_lado: { errores: resumenErrores(bulkConIdInvalido.data), cantidadEnRespuesta: (bulkConIdInvalido.data.response || []).length, nota: "si esto viene vacío o con error, un solo id malo en un lote de 20 puede tapar a los demás picks de ese lote" },
      singular: { errores: resumenErrores(singular.data), ...resumenFixture(singular.data, true) },
      estadisticas_endpoint_dedicado: { errores: resumenErrores(statsDedicado.data), cantidadEquipos: (statsDedicado.data.response || []).length, estadisticas: statsPorEquipo(statsDedicado.data.response) },
      ...(porTiempo ? { estadisticas_por_tiempo_crudo: { status: porTiempo.status, errores: resumenErrores(porTiempo.data), respuesta: porTiempo.data.response } } : {})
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
