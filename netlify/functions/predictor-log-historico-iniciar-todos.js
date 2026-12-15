// Lanza los jobs de backfill del log histórico para las combinaciones mercado × liga
// que todavía no arrancaron (84 en total = 12 ligas × 7 mercados). Con presupuesto de
// tiempo (como el motor de avance) para no arriesgar un timeout del navegador — si no
// alcanza a cubrir las 84 en una sola pasada, se ve en la respuesta cuántas quedan, y
// alcanza con volver a llamar al mismo link (los ya iniciados se saltan solos).

const { getStore, connectLambda } = require("@netlify/blobs");
const { MERCADOS_VALIDOS, obtenerTodosLosFinalizados } = require("./lib/log-historico-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");
const { LIGAS_OBJETIVO } = require("./lib/partidos-comun");

const PRESUPUESTO_MS = 8000; // conservador — esto lo dispara un navegador, no una función programada

async function handlerInterno(event) {
  connectLambda(event);
  const inicio = Date.now();
  const storeJobs = getStore("log-historico-jobs");
  const storePartidos = getStore("partidos-completos");

  const resumen = [];
  let cortadoPorTiempo = false;

  for (const leagueId of LIGAS_OBJETIVO) {
    if (Date.now() - inicio > PRESUPUESTO_MS) { cortadoPorTiempo = true; break; }

    // Antes de pedir los partidos de la liga (lo más caro), nos fijamos si ALGUNO de
    // los 7 mercados de esta liga todavía necesita arrancar — si los 7 ya están
    // iniciados o terminados, nos ahorramos el pedido entero.
    const claves = MERCADOS_VALIDOS.map(m => `${m}:${leagueId}`);
    const existentes = await Promise.all(claves.map(c => storeJobs.get(c, { type: "json" }).catch(() => null)));
    const faltantes = MERCADOS_VALIDOS.filter((m, i) => !existentes[i]);

    existentes.forEach((ex, i) => {
      if (ex) resumen.push({ clave: claves[i], estado: ex.terminado ? "ya_terminado" : "ya_en_curso" });
    });
    if (!faltantes.length) continue;

    const partidos = await obtenerTodosLosFinalizados(storePartidos, leagueId);

    for (const market of faltantes) {
      const clave = `${market}:${leagueId}`;
      if (!partidos.length) {
        resumen.push({ clave, estado: "sin_partidos" });
        continue;
      }
      const job = {
        clave, market, leagueId,
        fixtureIds: partidos.map(p => p.fixture.id),
        cursor: 0, guardados: 0, yaExistian: 0,
        saltados: { sin_resultado_real: 0, error_calculo: 0, insuficiente: 0 },
        muestraErrores: [], terminado: false, iniciado: new Date().toISOString()
      };
      await storeJobs.setJSON(clave, job);
      resumen.push({ clave, estado: "iniciado", n_partidos: partidos.length });
    }
  }

  const iniciados = resumen.filter(r => r.estado === "iniciado");
  const totalCombinaciones = LIGAS_OBJETIVO.length * MERCADOS_VALIDOS.length;
  return {
    statusCode: 200,
    body: JSON.stringify({
      mensaje: `${iniciados.length} jobs nuevos iniciados en esta pasada (de ${resumen.length}/${totalCombinaciones} combinaciones revisadas).`,
      cortadoPorTiempo,
      siguientePaso: cortadoPorTiempo ? "Volvé a llamar a este mismo link para seguir con las que faltan." : "Listo — las 84 combinaciones ya fueron revisadas.",
      totalPartidosNuevos: iniciados.reduce((a, r) => a + r.n_partidos, 0),
      resumen
    })
  };
}

exports.handler = async function (event) {
  try {
    return conCharsetUTF8(await handlerInterno(event));
  } catch (err) {
    return conCharsetUTF8({ statusCode: 200, body: JSON.stringify({ error: "error_inesperado", detalle: err.message }) });
  }
};
