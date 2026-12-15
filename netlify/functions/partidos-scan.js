// Función programada (corre sola, sin que nadie abra la app) que escanea diariamente
// las 4 ligas objetivo y guarda el partido COMPLETO (estadísticas, jugadores, eventos,
// árbitro) de cada uno que haya terminado — nuestra propia base de datos, para no
// depender de pedirle todo a la API cada vez que corremos una predicción o un backtest.

const { getStore, connectLambda } = require("@netlify/blobs");
const { LIGAS_OBJETIVO, guardarLotePartidos } = require("./lib/partidos-comun");
const { CONFIG_MERCADOS, MERCADOS_VALIDOS, claveLog, ejecutarConLimite } = require("./lib/log-historico-comun");

const BASE_URL = "https://v3.football.api-sports.io";

exports.handler = async function (event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) {
    return responder(500, { error: "Falta configurar API_FOOTBALL_KEY." });
  }
  const headers = { "x-apisports-key": API_KEY };
  const store = getStore("partidos-completos");

  // Ventana de 3 días hacia atrás, mismo criterio que arbitros-scan.js: cubre el caso
  // normal (ayer) y da margen si la función no corrió algún día.
  const fechas = [];
  for (let i = 1; i <= 3; i++) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - i);
    fechas.push(d.toISOString().slice(0, 10));
  }

  const errores = [];
  const todosLosPartidos = [];

  try {
    for (const fecha of fechas) {
      try {
        const resp = await fetch(`${BASE_URL}/fixtures?date=${fecha}&timezone=America/Argentina/Buenos_Aires`, { headers });
        const data = await resp.json();
        if (data.errors && Object.keys(data.errors).length) {
          errores.push(`fixtures ${fecha}: ${JSON.stringify(data.errors)}`);
          continue;
        }

        const candidatos = (data.response || []).filter(f =>
          LIGAS_OBJETIVO.includes(f.league.id) && f.fixture.status.short === "FT"
        );
        if (!candidatos.length) continue;

        const ids = candidatos.map(f => f.fixture.id);
        for (let i = 0; i < ids.length; i += 20) {
          const lote = ids.slice(i, i + 20);
          const respStats = await fetch(`${BASE_URL}/fixtures?ids=${lote.join("-")}`, { headers });
          const dataStats = await respStats.json();
          if (dataStats.errors && Object.keys(dataStats.errors).length) {
            errores.push(`stats ${fecha}: ${JSON.stringify(dataStats.errors)}`);
            continue;
          }
          todosLosPartidos.push(...(dataStats.response || []));
        }
      } catch (e) {
        errores.push(`${fecha}: ${e.message}`);
      }
    }

    const { procesados, nuevos } = await guardarLotePartidos(store, todosLosPartidos);

    // Cierre del log histórico — cualquier partido recién guardado como finalizado
    // puede tener predicciones esperando su resultado real (las que se calcularon un
    // día antes, vía predictor-log-diario.js). Se completan acá, aparte, sin que
    // dependa de que nadie use el Predictor en la app.
    const storeLog = getStore("log-predicciones");
    let cerrados = 0;
    const tareasCierre = [];
    for (const partidoCompleto of todosLosPartidos) {
      for (const market of MERCADOS_VALIDOS) tareasCierre.push({ partidoCompleto, market });
    }
    await ejecutarConLimite(tareasCierre, 8, async ({ partidoCompleto, market }) => {
      const clave = claveLog(market, partidoCompleto.fixture.id);
      const registro = await storeLog.get(clave, { type: "json" }).catch(() => null);
      if (!registro || registro.resultadoReal !== null) return; // no existe, o ya estaba cerrado
      const cfg = CONFIG_MERCADOS[market];
      const real = cfg.obtenerReal(partidoCompleto, partidoCompleto.teams.home.id, partidoCompleto.teams.away.id);
      if (real === null || real === undefined) return;
      registro.resultadoReal = real;
      registro.cerradoEn = new Date().toISOString();
      await storeLog.setJSON(clave, registro);
      cerrados++;
    });

    return responder(200, { procesados, nuevos, cerrados, errores });
  } catch (err) {
    return responder(502, { error: "Falló el escaneo diario.", detalle: err.message });
  }
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
