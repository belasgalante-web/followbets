// Diagnóstico puntual — corre calcularPrediccion para UN partido de UN mercado y
// devuelve el error completo (con stack trace) si falla, sin depender de que se vuelva
// a acumular en muestraErrores (que ya llegó a su límite de 5 muestras viejas).
// Uso: ?market=corners&fixtureId=1493132
//      ?market=corners&equipo1=Defensa&equipo2=San+Lorenzo  (busca el partido entre
//      hoy-2 y hoy+10 días contra la API en vivo — no depende de que ya esté guardado
//      en nuestra base de partidos-completos, así sirve también para uno que la app
//      todavía no cacheó)

const BASE_URL = "https://v3.football.api-sports.io";
const { getStore, connectLambda } = require("@netlify/blobs");
const { CONFIG_MERCADOS } = require("./lib/log-historico-comun");
const { claveFixture } = require("./lib/partidos-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

async function handlerInterno(event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  if (!p.market) return { statusCode: 400, body: JSON.stringify({ error: "Pasá ?market=X&fixtureId=Y (o &equipo1=&equipo2=)" }) };

  const cfg = CONFIG_MERCADOS[p.market];
  if (!cfg) return { statusCode: 400, body: JSON.stringify({ error: "Mercado inválido" }) };

  const API_KEY = process.env.API_FOOTBALL_KEY;
  const headers = API_KEY ? { "x-apisports-key": API_KEY } : {};

  let fixtureId = p.fixtureId;
  let datosFixture = null; // {homeId, awayId, kickoff, referee, leagueId} — de la API en vivo si se buscó por nombre

  if (!fixtureId) {
    if (!p.equipo1 || !p.equipo2) return { statusCode: 400, body: JSON.stringify({ error: "Pasá ?market=X&fixtureId=Y, o &equipo1=Nombre&equipo2=Nombre." }) };
    const e1 = p.equipo1.toLowerCase(), e2 = p.equipo2.toLowerCase();
    let encontrado = null;
    for (let i = -2; i <= 10 && !encontrado; i++) {
      const f = new Date(); f.setDate(f.getDate() + i);
      const fecha = f.toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
      const dia = await fetch(`${BASE_URL}/fixtures?date=${fecha}&timezone=America/Argentina/Buenos_Aires`, { headers }).then(r => r.json()).catch(() => ({}));
      encontrado = (dia.response || []).find(fx => {
        const h = fx.teams.home.name.toLowerCase(), a = fx.teams.away.name.toLowerCase();
        return (h.includes(e1) && a.includes(e2)) || (h.includes(e2) && a.includes(e1));
      });
    }
    if (!encontrado) return { statusCode: 200, body: JSON.stringify({ error: "No encontré ese partido entre hoy-2 y hoy+10 días." }) };
    fixtureId = encontrado.fixture.id;
    datosFixture = {
      homeId: encontrado.teams.home.id, awayId: encontrado.teams.away.id,
      kickoff: encontrado.fixture.date, referee: encontrado.fixture.referee, leagueId: encontrado.league.id,
      equipos: `${encontrado.teams.home.name} vs ${encontrado.teams.away.name}`, estado: encontrado.fixture.status.short
    };
  }

  if (!datosFixture) {
    const storePartidos = getStore("partidos-completos");
    const partidoCompleto = await storePartidos.get(claveFixture(fixtureId), { type: "json" }).catch(() => null);
    if (!partidoCompleto) return { statusCode: 200, body: JSON.stringify({ error: "No se encontró ese fixture en nuestra base. Probá con equipo1=&equipo2= para buscarlo en vivo." }) };
    datosFixture = {
      homeId: partidoCompleto.teams.home.id, awayId: partidoCompleto.teams.away.id,
      kickoff: partidoCompleto.fixture.date, referee: partidoCompleto.fixture.referee, leagueId: partidoCompleto.league.id
    };
  }

  try {
    const prediccion = await cfg.calcularPrediccion({
      fixtureId, homeId: datosFixture.homeId, awayId: datosFixture.awayId,
      kickoff: datosFixture.kickoff, referee: datosFixture.referee, leagueId: datosFixture.leagueId, headers
    });
    return { statusCode: 200, body: JSON.stringify({ ok: true, fixtureId, datosFixture, prediccion }, null, 2) };
  } catch (e) {
    return { statusCode: 200, body: JSON.stringify({ ok: false, fixtureId, datosFixture, error: e.message, stack: e.stack }, null, 2) };
  }
}

exports.handler = async function (event) {
  try {
    return conCharsetUTF8(await handlerInterno(event));
  } catch (err) {
    return conCharsetUTF8({ statusCode: 200, body: JSON.stringify({ error: "error_inesperado", detalle: err.message, stack: err.stack }) });
  }
};
