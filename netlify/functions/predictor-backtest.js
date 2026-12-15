// Backtesting del Predictor de Líneas — soporta los mercados Faltas, Remates y
// Tarjetas (parámetro market=faltas|remates|tarjetas, default faltas).
//
// El cálculo de cada predicción no le pide nada a la API en vivo para el historial de
// equipos/H2H — todo sale de nuestra base propia (partidos-completos). El único pedido
// en vivo que queda es el inicial, para armar la lista de partidos candidatos a testear.
//
// Cada resultado queda etiquetado con is_derby (clásico o no) — así se puede filtrar
// el detalle para comparar el error en clásicos vs. no clásicos sin correr nada aparte.
//
// Cada mercado define su propia forma de sacar el resultado REAL de un partido ya
// jugado: Faltas y Remates lo leen de "statistics" (un valor por equipo); Tarjetas lo
// calcula de "events" (los dos equipos juntos, evento por evento) — por eso
// "obtenerReal" vive en la config de cada mercado en vez de asumir una sola forma.

const { getStore, connectLambda } = require("@netlify/blobs");
const faltasCore = require("./lib/predictor-faltas-core");
const rematesCore = require("./lib/predictor-remates-core");
const tarjetasCore = require("./lib/predictor-tarjetas-core");
const golesCore = require("./lib/predictor-goles-core");
const tirosArcoCore = require("./lib/predictor-tiros-arco-core");
const cornersCore = require("./lib/predictor-corners-core");
const resultadoCore = require("./lib/predictor-resultado-core");
const { claveFixture, claveIndiceLiga } = require("./lib/partidos-comun");
const stats = require("./lib/predictor-stats");

const N_DEFAULT = 25;
const N_MAXIMO = 200; // subido a pedido — ver aviso de riesgo de timeout en volúmenes grandes

function realDesdeEstadistica(valorFn) {
  return (partidoCompleto, homeId, awayId) => {
    if (!partidoCompleto.statistics || partidoCompleto.statistics.length < 2) return null;
    const statsPropias = partidoCompleto.statistics.find(s => String(s.team.id) === String(homeId));
    const statsRival = partidoCompleto.statistics.find(s => String(s.team.id) === String(awayId));
    const valorHomeReal = valorFn(statsPropias ? statsPropias.statistics : null);
    const valorAwayReal = valorFn(statsRival ? statsRival.statistics : null);
    if (valorHomeReal === null || valorAwayReal === null) return null;
    return valorHomeReal + valorAwayReal;
  };
}

const MERCADOS = {
  faltas: {
    calcularPrediccion: (args) => faltasCore.calcularPrediccion({ ...args, city: null, omitirInformativo: true }),
    obtenerReal: realDesdeEstadistica(faltasCore.valorFaltas),
    modelVersion: stats.MODEL_VERSION,
    etiquetaDatoFaltante: "dato_faltas_faltante"
  },
  remates: {
    calcularPrediccion: (args) => rematesCore.calcularPrediccion(args),
    obtenerReal: realDesdeEstadistica(rematesCore.valorRemates),
    modelVersion: stats.MODEL_VERSION_REMATES,
    etiquetaDatoFaltante: "dato_remates_faltante"
  },
  tarjetas: {
    calcularPrediccion: (args) => tarjetasCore.calcularPrediccion(args),
    obtenerReal: (partidoCompleto) => {
      const puntos = tarjetasCore.calcularPuntosTarjetasPorEquipo(partidoCompleto);
      return puntos.home + puntos.away;
    },
    modelVersion: stats.MODEL_VERSION_TARJETAS,
    etiquetaDatoFaltante: "dato_tarjetas_faltante"
  },
  goles: {
    calcularPrediccion: (args) => golesCore.calcularPrediccion(args),
    obtenerReal: (partidoCompleto) => {
      if (!partidoCompleto.goals || partidoCompleto.goals.home === null || partidoCompleto.goals.away === null) return null;
      return partidoCompleto.goals.home + partidoCompleto.goals.away;
    },
    modelVersion: stats.MODEL_VERSION_GOLES,
    etiquetaDatoFaltante: "dato_goles_faltante"
  },
  tiros_arco: {
    calcularPrediccion: (args) => tirosArcoCore.calcularPrediccion(args),
    obtenerReal: realDesdeEstadistica(tirosArcoCore.valorEstadistica),
    modelVersion: stats.MODEL_VERSION_TIROS_ARCO,
    etiquetaDatoFaltante: "dato_tiros_arco_faltante"
  },
  corners: {
    calcularPrediccion: (args) => cornersCore.calcularPrediccion(args),
    obtenerReal: realDesdeEstadistica(cornersCore.valorEstadistica),
    modelVersion: stats.MODEL_VERSION_CORNERS,
    etiquetaDatoFaltante: "dato_corners_faltante"
  }
};
exports.handler = async function (event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return respond(500, { error: "Falta configurar API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };

  const p = event.queryStringParameters || {};
  const leagueId = p.leagueId;
  if (!leagueId) return respond(400, { error: "Falta el parámetro leagueId." });

  if (p.market === "resultado") {
    return await manejarBacktestResultado(p, leagueId, headers);
  }
  const market = MERCADOS[p.market] ? p.market : "faltas";
  const cfg = MERCADOS[market];
  const formulaRival = p.formula === "promedio" ? "promedio" : "ratio"; // solo aplica a remates, se ignora en faltas
  const usarXg = p.usarXg === "no" ? "no" : "si"; // solo aplica a tiros_arco/goles, se ignora en el resto
  const usarFactorLocalia = p.usarFactorLocalia === "no" ? "no" : "si"; // solo aplica a goles/resultado
  const usarElo = p.usarElo === "no" ? "no" : "si"; // solo aplica a goles/resultado
  const usarFatiga = p.usarFatiga === "no" ? "no" : "si"; // solo aplica a goles/resultado
  const lambdaOverride = p.lambda || null; // aplica a los 7 mercados, para probar sensibilidad al decaimiento temporal
  const usarH2H = p.usarH2H === "no" ? "no" : "si"; // aplica a los 7 mercados
  const n = Math.min(N_MAXIMO, Math.max(1, parseInt(p.n, 10) || N_DEFAULT));
  const forzar = p.forzar === "1";

  const storeReportes = getStore("backtest-reportes");
  const claveCache = `${market}:${leagueId}:${n}:${cfg.modelVersion}${market === "remates" ? ":" + formulaRival : ""}${(market === "tiros_arco" || market === "goles") ? ":" + usarXg : ""}${market === "goles" ? ":" + usarFactorLocalia + ":" + usarElo + ":" + usarFatiga : ""}:lambda${lambdaOverride || "def"}:h2h${usarH2H}`;
  if (!forzar) {
    try {
      const cacheado = await storeReportes.get(claveCache, { type: "json" });
      if (cacheado) return respond(200, cacheado);
    } catch (e) { /* nada cacheado todavía */ }
  }

  try {
    const storePartidos = getStore("partidos-completos");
    const fixtures = await obtenerCandidatosDesdeBase(storePartidos, leagueId, n);
    if (!fixtures.length) {
      return respond(200, { error: "sin_partidos", message: "No se encontraron partidos finalizados para esta liga en nuestra base." });
    }

    const resultados = [];
    const saltados = { sin_resultado_real: 0, [cfg.etiquetaDatoFaltante]: 0, error_calculo: 0, datos_insuficientes: 0 };
    const muestraInsuficientes = [];
    const muestraErrores = [];

    // En tandas de a 20, no todos secuencial — con n=100 partidos, uno por uno corre
    // serio riesgo de superar el tiempo máximo de Netlify (ya nos pasó con la
    // herramienta de Dixon-Coles, y con Corners en La Liga se hizo evidente que esto
    // también afectaba al backtest principal).
    const TAMANO_TANDA_BACKTEST = 8;
    for (let i = 0; i < fixtures.length; i += TAMANO_TANDA_BACKTEST) {
      const tanda = fixtures.slice(i, i + TAMANO_TANDA_BACKTEST);
      const resultadosTanda = await Promise.all(tanda.map(async partidoCompleto => {
        const homeId = partidoCompleto.teams.home.id, awayId = partidoCompleto.teams.away.id;

        const totalReal = cfg.obtenerReal(partidoCompleto, homeId, awayId);
        if (totalReal === null) return { tipo: "sin_dato" };

        let prediccion;
        try {
          prediccion = await cfg.calcularPrediccion({
            fixtureId: partidoCompleto.fixture.id, homeId, awayId, kickoff: partidoCompleto.fixture.date,
            referee: partidoCompleto.fixture.referee, leagueId, headers, formulaRival, usarXg, usarFactorLocalia, usarElo, usarFatiga, lambdaOverride, usarH2H
          });
        } catch (e) {
          return { tipo: "error", fecha: partidoCompleto.fixture.date, equipos: `${partidoCompleto.teams.home.name} vs ${partidoCompleto.teams.away.name}`, error: e.message };
        }

        if (prediccion.error) {
          return {
            tipo: "insuficiente", fecha: partidoCompleto.fixture.date, equipos: `${partidoCompleto.teams.home.name} vs ${partidoCompleto.teams.away.name}`,
            home_matches_used: prediccion.data_window ? prediccion.data_window.home_matches_used : null,
            away_matches_used: prediccion.data_window ? prediccion.data_window.away_matches_used : null
          };
        }

        const diferencialGol = (partidoCompleto.goals && partidoCompleto.goals.home !== null && partidoCompleto.goals.away !== null)
          ? Math.abs(partidoCompleto.goals.home - partidoCompleto.goals.away) : null;

        return {
          tipo: "ok",
          fixtureId: partidoCompleto.fixture.id, fecha: partidoCompleto.fixture.date,
          equipos: `${partidoCompleto.teams.home.name} vs ${partidoCompleto.teams.away.name}`,
          real: totalReal, expected_value: prediccion.expected_value, fair_line: prediccion.fair_line,
          std_dev: prediccion.std_dev, diferencial_gol: diferencialGol,
          lines: prediccion.lines, confidence: prediccion.confidence.label,
          is_derby: prediccion.context_adjustment ? !!prediccion.context_adjustment.is_derby : false
        };
      }));

      resultadosTanda.forEach(r => {
        if (r.tipo === "sin_dato") { saltados[cfg.etiquetaDatoFaltante]++; return; }
        if (r.tipo === "error") {
          saltados.error_calculo++;
          if (muestraErrores.length < 5) muestraErrores.push({ fecha: r.fecha, equipos: r.equipos, error: r.error });
          return;
        }
        if (r.tipo === "insuficiente") {
          saltados.datos_insuficientes++;
          if (muestraInsuficientes.length < 5) muestraInsuficientes.push({ fecha: r.fecha, equipos: r.equipos, home_matches_used: r.home_matches_used, away_matches_used: r.away_matches_used });
          return;
        }
        const { tipo, ...resto } = r;
        resultados.push(resto);
      });
    }

    const reporte = construirReporte(market, cfg, leagueId, n, fixtures.length, resultados, saltados, muestraInsuficientes, muestraErrores);
    try { await storeReportes.setJSON(claveCache, reporte); } catch (e) { /* si falla el cacheo, igual devolvemos el resultado */ }
    return respond(200, reporte);
  } catch (err) {
    return respond(502, { error: "No se pudo correr el backtest.", detalle: err.message });
  }
};

// Candidatos para el backtest: salen de NUESTRA propia base (índice por liga), no de
// preguntarle a la API en vivo por una temporada puntual — así aprovechamos todo lo
// que venimos guardando desde enero 2025, sin quedar limitados a la temporada europea
// "actual" (que para 3 de las 4 ligas recién empezó y tiene pocos partidos todavía).
// El índice ya viene ordenado por fecha descendente; leemos con margen de sobra por si
// alguno no está realmente finalizado, y cortamos en n una vez que tenemos suficientes.
async function obtenerCandidatosDesdeBase(storePartidos, leagueId, n, offset) {
  offset = offset || 0;
  const indice = await storePartidos.get(claveIndiceLiga(leagueId), { type: "json" }).catch(() => null) || [];
  const margen = Math.min(indice.length, (n + offset) * 3);
  const candidatosIds = indice.slice(0, margen).map(e => e.fixtureId);
  const partidos = await Promise.all(candidatosIds.map(id => storePartidos.get(claveFixture(id), { type: "json" }).catch(() => null)));
  return partidos
    .filter(p => p && p.fixture && p.fixture.status && ["FT", "AET", "PEN"].includes(p.fixture.status.short))
    .slice(offset, offset + n);
}

// A partir de un conjunto de resultados ya evaluados, calcula MAE/RMSE/Brier/calibración
// — y, si se pide, solo sobre un subconjunto (para poder comparar clásicos vs. el resto
// sin tener que correr el backtest de nuevo).
function calcularMetricas(resultados) {
  const errores = resultados.map(r => r.expected_value - r.real);
  const mae = errores.reduce((a, e) => a + Math.abs(e), 0) / errores.length;
  const rmse = Math.sqrt(errores.reduce((a, e) => a + e * e, 0) / errores.length);
  const sesgoPromedio = errores.reduce((a, e) => a + e, 0) / errores.length; // + = sobreestima, - = subestima

  const puntosCalibración = [];
  resultados.forEach(r => {
    r.lines.forEach(l => {
      puntosCalibración.push({ prob: l.over / 100, ocurrio: r.real > l.linea ? 1 : 0 });
    });
  });
  const brier = puntosCalibración.reduce((a, p) => a + Math.pow(p.prob - p.ocurrio, 2), 0) / puntosCalibración.length;

  return { n: resultados.length, mae: Number(mae.toFixed(2)), rmse: Number(rmse.toFixed(2)), sesgo_promedio: Number(sesgoPromedio.toFixed(2)), brier_score: Number(brier.toFixed(3)) };
}

// Compara la dispersión que el modelo ASUME (std_dev que calculó para cada partido)
// contra la dispersión REAL observada en los resultados — para separar "el número
// central está mal" de "el número central está bien pero la incertidumbre alrededor
// está mal calibrada" (dos problemas distintos que un MAE/sesgo no distinguen).
//
// El indicador clave es el "desvío estandarizado": para cada partido, (real-esperado)/std_dev
// del propio partido. Si el modelo está bien calibrado, la desviación estándar de esos
// valores across partidos debería rondar 1.0. Por encima de 1 => el modelo subestima
// cuánto puede variar el resultado (línea justa OK, pero las probabilidades de las líneas
// alejadas del centro van a salir mal). Por debajo de 1 => el modelo exagera la incertidumbre.
function calcularDispersión(resultados) {
  const conStdDev = resultados.filter(r => r.std_dev && r.std_dev > 0);
  if (!conStdDev.length) return null;

  const desvioModeloPromedio = conStdDev.reduce((a, r) => a + r.std_dev, 0) / conStdDev.length;

  const errores = conStdDev.map(r => r.expected_value - r.real);
  const mediaErrores = errores.reduce((a, e) => a + e, 0) / errores.length;
  const desvioRealObservado = Math.sqrt(errores.reduce((a, e) => a + Math.pow(e - mediaErrores, 2), 0) / errores.length);

  const estandarizados = conStdDev.map(r => (r.expected_value - r.real) / r.std_dev);
  const mediaEstandarizados = estandarizados.reduce((a, e) => a + e, 0) / estandarizados.length;
  const desvioEstandarizado = Math.sqrt(estandarizados.reduce((a, e) => a + Math.pow(e - mediaEstandarizados, 2), 0) / estandarizados.length);

  return {
    n: conStdDev.length,
    desvio_modelo_promedio: Number(desvioModeloPromedio.toFixed(2)),
    desvio_real_observado: Number(desvioRealObservado.toFixed(2)),
    desvio_estandarizado: Number(desvioEstandarizado.toFixed(2)),
    lectura: desvioEstandarizado > 1.15 ? "el modelo subestima la variabilidad real (líneas alejadas del centro van a salir mal calibradas)"
      : (desvioEstandarizado < 0.85 ? "el modelo sobreestima la variabilidad real" : "la variabilidad asumida está razonablemente calibrada")
  };
}

// Partidos donde el real superó bastante lo esperado ("outliers" del lado Over) vs. el
// resto — comparamos el diferencial de gol final de cada grupo. Si los outliers tienen
// un diferencial de gol notablemente más alto en promedio, es una pista de que están
// asociados a partidos lopsided/con vaivenes — no prueba una remontada puntual (para
// eso hace falta la línea de tiempo de goles, pendiente aparte), pero es una primera
// señal barata con datos que ya tenemos.
// Un "outlier" se define por z-score, no por múltiplo fijo — un múltiplo fijo dispara
// con facilidad cuando el esperado ya es bajo (esperado=1.96 → alcanza con 3 goles/
// tiros/faltas, ni siquiera una desviación estándar de diferencia), y se queda corto
// cuando el esperado es alto. El z-score normaliza por la dispersión NATURAL de cada
// partido puntual (el std_dev que el propio motor ya calcula) — mismo criterio en
// Goles y en el resto de los mercados con línea.
function calcularAnalisisOutliers(resultados, umbralZ) {
  const conStdDev = resultados.filter(r => r.std_dev && r.std_dev > 0);
  if (!conStdDev.length) return null;
  const conZ = conStdDev.map(r => ({ ...r, z_score: (r.real - r.expected_value) / r.std_dev }));
  const outliers = conZ.filter(r => Math.abs(r.z_score) >= umbralZ);
  const resto = conZ.filter(r => Math.abs(r.z_score) < umbralZ);
  if (!outliers.length) return { umbral_z: umbralZ, n_outliers: 0, mensaje: "No hubo partidos que superaran el umbral en esta muestra." };
  const promedioDif = arr => arr.reduce((a, r) => a + Math.abs(r.real - r.expected_value), 0) / arr.length;
  return {
    umbral_z: umbralZ, n_outliers: outliers.length, n_resto: resto.length,
    diferencial_gol_promedio_outliers: Number(promedioDif(outliers).toFixed(2)),
    diferencial_gol_promedio_resto: resto.length ? Number(promedioDif(resto).toFixed(2)) : null,
    ejemplos_outliers: outliers.slice(0, 8).map(r => ({ equipos: r.equipos, real: r.real, esperado: r.expected_value, z_score: Number(r.z_score.toFixed(2)) }))
  };
}

function construirReporte(market, cfg, leagueId, nPedido, nEncontrados, resultados, saltados, muestraInsuficientes, muestraErrores) {
  if (!resultados.length) {
    return {
      market, league_id: leagueId, n_pedido: nPedido, n_encontrados: nEncontrados, n_evaluados: 0,
      timestamp: new Date().toISOString(), model_version: cfg.modelVersion,
      error: "sin_resultados", message: "Ninguno de los partidos encontrados tenía datos suficientes para comparar.",
      saltados, muestra_insuficientes: muestraInsuficientes, muestra_errores: muestraErrores
    };
  }

  const metricas = calcularMetricas(resultados);
  const dispersión = calcularDispersión(resultados);
  const analisisOutliers = calcularAnalisisOutliers(resultados, 2);

  const puntosCalibración = [];
  resultados.forEach(r => { r.lines.forEach(l => { puntosCalibración.push({ prob: l.over / 100, ocurrio: r.real > l.linea ? 1 : 0 }); }); });

  const baldes = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100].slice(0, -1).map(inicio => {
    const enBalde = puntosCalibración.filter(p => p.prob * 100 >= inicio && p.prob * 100 < inicio + 10);
    if (!enBalde.length) return null;
    const probPromedio = enBalde.reduce((a, p) => a + p.prob, 0) / enBalde.length;
    const frecuenciaReal = enBalde.reduce((a, p) => a + p.ocurrio, 0) / enBalde.length;
    return {
      rango: `${inicio}-${inicio + 10}%`, cantidad: enBalde.length,
      probabilidad_promedio: Number((probPromedio * 100).toFixed(1)),
      frecuencia_real: Number((frecuenciaReal * 100).toFixed(1))
    };
  }).filter(Boolean);

  // Clásicos vs. resto — solo si hay al menos un clásico en la muestra, para no
  // devolver un bloque vacío/engañoso cuando no aplica.
  const derbis = resultados.filter(r => r.is_derby);
  const noDerbis = resultados.filter(r => !r.is_derby);
  const comparacionDerbis = derbis.length ? {
    clasicos: calcularMetricas(derbis),
    resto: calcularMetricas(noDerbis),
    nota: "Comparación informativa — el modelo NO usa is_derby para ajustar el cálculo en este mercado todavía."
  } : null;

  return {
    market, league_id: leagueId, n_pedido: nPedido, n_encontrados: nEncontrados, n_evaluados: resultados.length,
    timestamp: new Date().toISOString(), model_version: cfg.modelVersion,
    mae: metricas.mae, rmse: metricas.rmse, sesgo_promedio: metricas.sesgo_promedio, brier_score: metricas.brier_score,
    dispersion: dispersión,
    analisis_outliers: analisisOutliers,
    calibracion_por_balde: baldes,
    comparacion_clasicos: comparacionDerbis,
    saltados, muestra_insuficientes: muestraInsuficientes, muestra_errores: muestraErrores,
    detalle_partidos: resultados.map(r => ({
      fixtureId: r.fixtureId, fecha: r.fecha, equipos: r.equipos, is_derby: r.is_derby,
      real: r.real, esperado: r.expected_value, linea_justa: r.fair_line,
      error: Number((r.expected_value - r.real).toFixed(2)), confianza: r.confidence
    }))
  };
}

// Backtest dedicado para Resultado (1X2) — es una clasificación de 3 categorías, no un
// total con línea Over/Under como los otros 6 mercados, así que las métricas son
// distintas (precisión y Brier multi-clase, no MAE/RMSE) y no tiene sentido forzarlo al
// mismo molde. Vive aparte para no arriesgar el pipeline numérico que ya funciona bien.
async function manejarBacktestResultado(p, leagueId, headers) {
  const n = Math.min(N_MAXIMO, Math.max(1, parseInt(p.n, 10) || N_DEFAULT));
  const forzar = p.forzar === "1";
  const usarArbitro = p.usarArbitro === "no" ? "no" : "si";
  const usarXg = p.usarXg === "no" ? "no" : "si";
  const usarFactorLocalia = p.usarFactorLocalia === "no" ? "no" : "si";
  const usarElo = p.usarElo === "no" ? "no" : "si";
  const usarFatiga = p.usarFatiga === "no" ? "no" : "si";
  const usarH2H = p.usarH2H === "no" ? "no" : "si";
  const lambdaOverride = p.lambda || null;
  const storeReportes = getStore("backtest-reportes");
  const claveCache = `resultado:${leagueId}:${n}:${stats.MODEL_VERSION_RESULTADO}:${usarArbitro}:${usarXg}:${usarFactorLocalia}:${usarElo}:${usarFatiga}:${usarH2H}:lambda${lambdaOverride || "def"}`;

  if (!forzar) {
    try {
      const cacheado = await storeReportes.get(claveCache, { type: "json" });
      if (cacheado) return respond(200, cacheado);
    } catch (e) { /* nada cacheado todavía */ }
  }

  try {
    const storePartidos = getStore("partidos-completos");
    const fixtures = await obtenerCandidatosDesdeBase(storePartidos, leagueId, n);
    if (!fixtures.length) {
      return respond(200, { error: "sin_partidos", message: "No se encontraron partidos finalizados para esta liga en nuestra base." });
    }

    const resultados = [];
    const saltados = { sin_resultado_real: 0, dato_goles_faltante: 0, error_calculo: 0, datos_insuficientes: 0 };
    const muestraErrores = [];

    // Mismo arreglo que en el pipeline numérico — en tandas, no secuencial.
    const TAMANO_TANDA_BACKTEST = 8;
    for (let i = 0; i < fixtures.length; i += TAMANO_TANDA_BACKTEST) {
      const tanda = fixtures.slice(i, i + TAMANO_TANDA_BACKTEST);
      const resultadosTanda = await Promise.all(tanda.map(async partidoCompleto => {
        const homeId = partidoCompleto.teams.home.id, awayId = partidoCompleto.teams.away.id;
        if (!partidoCompleto.goals || partidoCompleto.goals.home === null || partidoCompleto.goals.away === null) {
          return { tipo: "sin_dato" };
        }
        const real = partidoCompleto.goals.home > partidoCompleto.goals.away ? "local"
          : (partidoCompleto.goals.home === partidoCompleto.goals.away ? "empate" : "visitante");

        let prediccion;
        try {
          prediccion = await resultadoCore.calcularPrediccion({
            fixtureId: partidoCompleto.fixture.id, homeId, awayId, kickoff: partidoCompleto.fixture.date,
            referee: partidoCompleto.fixture.referee, leagueId, headers, usarArbitro, usarXg, usarFactorLocalia, usarElo, usarFatiga, usarH2H, lambdaOverride
          });
        } catch (e) {
          return { tipo: "error", fecha: partidoCompleto.fixture.date, equipos: `${partidoCompleto.teams.home.name} vs ${partidoCompleto.teams.away.name}`, error: e.message };
        }
        if (prediccion.error) return { tipo: "insuficiente" };

        return {
          tipo: "ok",
          fixtureId: partidoCompleto.fixture.id, fecha: partidoCompleto.fixture.date,
          equipos: `${partidoCompleto.teams.home.name} vs ${partidoCompleto.teams.away.name}`,
          real, probabilities: prediccion.probabilities, most_likely: prediccion.most_likely,
          is_derby: prediccion.context_adjustment ? !!prediccion.context_adjustment.is_derby : false
        };
      }));

      resultadosTanda.forEach(r => {
        if (r.tipo === "sin_dato") { saltados.dato_goles_faltante++; return; }
        if (r.tipo === "error") {
          saltados.error_calculo++;
          if (muestraErrores.length < 5) muestraErrores.push({ fecha: r.fecha, equipos: r.equipos, error: r.error });
          return;
        }
        if (r.tipo === "insuficiente") { saltados.datos_insuficientes++; return; }
        const { tipo, ...resto } = r;
        resultados.push(resto);
      });
    }

    const reporte = construirReporteResultado(leagueId, n, fixtures.length, resultados, saltados, muestraErrores);
    try { await storeReportes.setJSON(claveCache, reporte); } catch (e) { /* si falla el cacheo, igual devolvemos */ }
    return respond(200, reporte);
  } catch (err) {
    return respond(502, { error: "No se pudo correr el backtest.", detalle: err.message });
  }
}

function construirReporteResultado(leagueId, nPedido, nEncontrados, resultados, saltados, muestraErrores) {
  if (!resultados.length) {
    return {
      market: "resultado", league_id: leagueId, n_pedido: nPedido, n_encontrados: nEncontrados, n_evaluados: 0,
      timestamp: new Date().toISOString(), model_version: stats.MODEL_VERSION_RESULTADO,
      error: "sin_resultados", saltados, muestra_errores: muestraErrores
    };
  }

  const aciertos = resultados.filter(r => r.most_likely === r.real).length;
  const precision = aciertos / resultados.length;

  // Brier multi-clase: para cada partido, suma de (prob asignada - ocurrió?)^2 sobre
  // las 3 categorías. 0 es perfecto; 0.667 es "no sabe nada" (33% parejo en las 3).
  let sumaBrier = 0;
  resultados.forEach(r => {
    ["local", "empate", "visitante"].forEach(cat => {
      const prob = r.probabilities[cat] / 100;
      const ocurrio = r.real === cat ? 1 : 0;
      sumaBrier += Math.pow(prob - ocurrio, 2);
    });
  });
  const brierMultclase = sumaBrier / resultados.length;

  // Calibración por categoría: de todos los partidos donde predijimos a un equipo con
  // tal probabilidad de ganar/empatar, ¿con qué frecuencia pasó de verdad?
  const calibracionPorCategoria = {};
  ["local", "empate", "visitante"].forEach(cat => {
    const baldes = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100].slice(0, -1).map(inicio => {
      const enBalde = resultados.filter(r => r.probabilities[cat] >= inicio && r.probabilities[cat] < inicio + 10);
      if (!enBalde.length) return null;
      const probPromedio = enBalde.reduce((a, r) => a + r.probabilities[cat], 0) / enBalde.length;
      const frecuenciaReal = enBalde.filter(r => r.real === cat).length / enBalde.length;
      return { rango: `${inicio}-${inicio + 10}%`, cantidad: enBalde.length, probabilidad_promedio: Number(probPromedio.toFixed(1)), frecuencia_real: Number((frecuenciaReal * 100).toFixed(1)) };
    }).filter(Boolean);
    calibracionPorCategoria[cat] = baldes;
  });

  const distribucionReal = {
    local: resultados.filter(r => r.real === "local").length,
    empate: resultados.filter(r => r.real === "empate").length,
    visitante: resultados.filter(r => r.real === "visitante").length
  };

  const derbis = resultados.filter(r => r.is_derby);
  const comparacionDerbis = derbis.length ? {
    n_clasicos: derbis.length,
    precision_clasicos: Number((derbis.filter(r => r.most_likely === r.real).length / derbis.length).toFixed(3)),
    nota: "Comparación informativa — el modelo NO usa is_derby para ajustar el cálculo en este mercado todavía."
  } : null;

  return {
    market: "resultado", league_id: leagueId, n_pedido: nPedido, n_encontrados: nEncontrados, n_evaluados: resultados.length,
    timestamp: new Date().toISOString(), model_version: stats.MODEL_VERSION_RESULTADO,
    precision: Number(precision.toFixed(3)), brier_score_multiclase: Number(brierMultclase.toFixed(3)),
    distribucion_real: distribucionReal,
    calibracion_por_categoria: calibracionPorCategoria,
    comparacion_clasicos: comparacionDerbis,
    saltados, muestra_errores: muestraErrores,
    detalle_partidos: resultados.map(r => ({
      fixtureId: r.fixtureId, fecha: r.fecha, equipos: r.equipos, is_derby: r.is_derby,
      real: r.real, prediccion: r.most_likely, acerto: r.most_likely === r.real,
      probabilidades: r.probabilities
    }))
  };
}

function respond(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
