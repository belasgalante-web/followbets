// Diagnóstico puntual, descartable — averigua por qué la pestaña Posiciones de un partido de
// fútbol americano puede salir vacía. Muestra, para NFL (o ?league=2 para NCAA):
//   1) qué temporadas existen y si la API dice que tienen tabla de posiciones (coverage),
//   2) la respuesta REAL de /standings para la temporada vigente y para la anterior
//      (cantidad de equipos, errores textuales de la API y un equipo de muestra).
// Si la vigente trae error y la anterior no, el límite es del plan (temporada bloqueada);
// si ambas vienen vacías sin error, la tabla todavía no está publicada.
// Uso: /.netlify/functions/diagnostico-nfl-posiciones            (?season=2026 para forzar una)
// Gasta 3 pedidos del plan.

const BASE_URL = "https://v1.american-football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return salida({ error: "Falta API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  const liga = p.league || "1";

  const pedir = async ruta => (await fetch(`${BASE_URL}${ruta}`, { headers })).json();
  const resumir = data => {
    const lista = data.response || [];
    return {
      errores: data.errors && (Array.isArray(data.errors) ? data.errors : Object.values(data.errors)).length ? data.errors : null,
      equipos: lista.length,
      divisiones: [...new Set(lista.map(e => e.division || e.conference).filter(Boolean))].length,
      muestra: lista[0] ? { division: lista[0].division, conference: lista[0].conference, position: lista[0].position, team: lista[0].team && lista[0].team.name, won: lista[0].won, lost: lista[0].lost, ties: lista[0].ties, points: lista[0].points } : null
    };
  };

  try {
    const ligas = await pedir(`/leagues?id=${liga}`);
    const item = (ligas.response || [])[0];
    const temporadas = item ? (item.seasons || []) : [];
    const vigente = temporadas.find(s => s.current) || temporadas.slice().sort((a, b) => b.year - a.year)[0];
    const temporada = p.season || (vigente && vigente.year);
    if (!temporada) return salida({ error: "No se pudo determinar la temporada.", ligas: ligas.errors || null });

    const [actual, anterior] = await Promise.all([
      pedir(`/standings?league=${liga}&season=${temporada}`),
      pedir(`/standings?league=${liga}&season=${Number(temporada) - 1}`)
    ]);

    return salida({
      liga,
      temporadaProbada: Number(temporada),
      coverageTemporadas: temporadas.slice().sort((a, b) => b.year - a.year).slice(0, 4).map(s => ({ year: s.year, current: s.current, standings: s.coverage && s.coverage.standings })),
      standingsTemporadaVigente: resumir(actual),
      standingsTemporadaAnterior: { year: Number(temporada) - 1, ...resumir(anterior) }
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
