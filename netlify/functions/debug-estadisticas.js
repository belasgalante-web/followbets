// Diagnóstico — muestra el array de "statistics" crudo (todos los tipos, tal cual los
// devuelve la API) de un partido puntual ya guardado en nuestra base. Existe solo para
// confirmar si xG ("Expected Goals" o similar) está disponible antes de decidir si lo
// usamos en Tiros al Arco — no se usa en el cálculo en sí.

const { getStore, connectLambda } = require("@netlify/blobs");
const { claveFixture } = require("./lib/partidos-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const fixtureId = (event.queryStringParameters || {}).fixtureId;
  if (!fixtureId) return { statusCode: 400, body: JSON.stringify({ error: "Falta el parámetro fixtureId." }) };

  const store = getStore("partidos-completos");
  const partido = await store.get(claveFixture(fixtureId), { type: "json" }).catch(() => null);
  if (!partido) return { statusCode: 404, body: JSON.stringify({ error: "No tenemos ese partido guardado." }) };

  const tiposPorEquipo = (partido.statistics || []).map(s => ({
    equipo: s.team.name,
    tipos_de_estadistica_presentes: (s.statistics || []).map(x => `${x.type}: ${x.value}`)
  }));

  return {
    statusCode: 200,
    body: JSON.stringify({
      equipos: `${partido.teams.home.name} vs ${partido.teams.away.name}`,
      liga: partido.league.name, ligaId: partido.league.id,
      estadisticas_por_equipo: tiposPorEquipo
    }, null, 2)
  };
}

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
