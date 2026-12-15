// Función programada — corre UNA VEZ POR DÍA. Busca los partidos de MAÑANA (de las 12
// ligas objetivo) y, para cada uno, calcula y guarda (si no existe ya) la predicción de
// los 7 mercados — sin depender de que nadie abra la app. Queda "congelada": si ya
// existe un registro para ese partido+mercado, no se vuelve a tocar, así el número
// que ve un usuario que entra el día del partido es el mismo que quedó guardado acá.
//
// El resultado real se completa aparte, cuando el partido efectivamente termine —
// eso lo hace partidos-scan.js, que ya detecta partidos finalizados todos los días.

const { getStore, connectLambda } = require("@netlify/blobs");
const { LIGAS_OBJETIVO } = require("./lib/partidos-comun");
const { CONFIG_MERCADOS, MERCADOS_VALIDOS, claveLog, ejecutarConLimite } = require("./lib/log-historico-comun");

const BASE_URL = "https://v3.football.api-sports.io";
const CONCURRENCIA_MAXIMA = 8;
const PRESUPUESTO_MS = 25000; // confirmado con "Run now" que esta vía (invocación programada) tolera bastante más que un pedido HTTP común desde el navegador — ese era el problema real, no el tiempo en sí

exports.handler = async function (event) {
  connectLambda(event);
  const inicio = Date.now();
  const storeDiag = getStore("backtest-diagnostico");
  const bitacora = async (datos) => {
    try { await storeDiag.setJSON("ultima-corrida-log-diario", { timestamp: new Date().toISOString(), ...datos }); } catch (e) { /* nunca debe tumbar nada */ }
  };
  await bitacora({ etapa: "arrancando" });

  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return responder(500, { error: "Falta configurar API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const storeLog = getStore("log-predicciones");

  const manana = new Date(Date.now() + 24 * 60 * 60 * 1000 - 3 * 60 * 60 * 1000); // "mañana" según la fecha de Argentina (UTC-3), no la fecha UTC del servidor — cerca de la medianoche UTC, ambas difieren en un día
  const fechaManana = manana.toISOString().slice(0, 10);

  try {
    const resp = await fetch(`${BASE_URL}/fixtures?date=${fechaManana}&timezone=America/Argentina/Buenos_Aires`, { headers });
    const data = await resp.json();
    if (data.errors && Object.keys(data.errors).length) {
      await bitacora({ etapa: "error_api", detalle: data.errors });
      return responder(502, { error: "Error consultando la API.", detalle: data.errors });
    }

    const candidatos = (data.response || []).filter(f => LIGAS_OBJETIVO.includes(f.league.id) && f.fixture.status.short === "NS");
    await bitacora({ etapa: "candidatos_encontrados", totalDelDia: (data.response || []).length, candidatos: candidatos.length });

    const tareas = [];
    for (const f of candidatos) {
      for (const market of MERCADOS_VALIDOS) tareas.push({ fixture: f, market });
    }

    // Una sola pasada, con concurrencia limitada, y el chequeo de tiempo DENTRO de cada
    // tarea individual — así el límite de tiempo cubre todo el proceso (revisar si ya
    // existe + calcular + guardar), no solo una parte. Si se corta a mitad de camino,
    // las tareas que no llegaron a tocarse quedan intactas para la próxima corrida.
    let guardados = 0, yaExistian = 0, saltados = 0, noAlcanzoElTiempo = 0;
    const errores = [];

    await ejecutarConLimite(tareas, CONCURRENCIA_MAXIMA, async ({ fixture, market }) => {
      if (Date.now() - inicio > PRESUPUESTO_MS) { noAlcanzoElTiempo++; return; }

      const clave = claveLog(market, fixture.fixture.id);
      const yaExiste = await storeLog.get(clave, { type: "json" }).catch(() => null);
      if (yaExiste) { yaExistian++; return; }

      const cfg = CONFIG_MERCADOS[market];
      try {
        const prediccion = await cfg.calcularPrediccion({
          fixtureId: fixture.fixture.id, homeId: fixture.teams.home.id, awayId: fixture.teams.away.id,
          kickoff: fixture.fixture.date, referee: fixture.fixture.referee, leagueId: fixture.league.id, headers
        });
        if (!prediccion || prediccion.error) { saltados++; return; }

        await storeLog.setJSON(clave, {
          fixtureId: fixture.fixture.id, market, leagueId: fixture.league.id, kickoff: fixture.fixture.date,
          homeId: fixture.teams.home.id, awayId: fixture.teams.away.id,
          homeName: fixture.teams.home.name, awayName: fixture.teams.away.name,
          modelVersion: cfg.modelVersion, origen: "diaria",
          calculadoEn: new Date().toISOString(),
          prediccion, resultadoReal: null, cerradoEn: null
        });
        guardados++;
      } catch (e) {
        saltados++;
        if (errores.length < 5) errores.push({ fixtureId: fixture.fixture.id, market, error: e.message });
      }
    });

    const cortadoPorTiempo = noAlcanzoElTiempo > 0;
    await bitacora({ etapa: "terminado", totalTareas: tareas.length, guardados, yaExistian, saltados, noAlcanzoElTiempo, msUsados: Date.now() - inicio });
    return responder(200, {
      fecha: fechaManana, partidosEncontrados: candidatos.length, totalTareas: tareas.length,
      guardados, yaExistian, saltados, cortadoPorTiempo,
      siguientePaso: cortadoPorTiempo ? "Volvé a llamar a este mismo link para seguir con lo que falta." : "Listo — todo lo de mañana ya está cubierto.",
      errores
    });
  } catch (err) {
    await bitacora({ etapa: "error_inesperado", mensaje: err.message, stack: err.stack });
    return responder(502, { error: "Falló la alta diaria del log histórico.", detalle: err.message });
  }
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
