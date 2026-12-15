// Núcleo de cálculo del Predictor de Líneas — mercado Corners, v1.
//
// Mismo esqueleto que Tiros totales (rival + localía + H2H, sin árbitro, sin ajuste de
// clásico — etiquetado para análisis, no aplicado). Confirmado con investigación
// específica de corners (no una generalización desde otros mercados): los factores que
// más aparecen en la literatura son posesión, formación/estilo ofensivo, y el mismo
// problema de contaminación por estado del marcador y tarjetas rojas que ya habíamos
// identificado nosotros mismos para Tiros totales — evidencia de que esa idea aplica
// más ampliamente, no solo a un mercado.
//
// Deliberadamente NO incluye todavía (quedan anotados como candidatos, mismo criterio
// que Tiros totales): posesión como factor, y la limpieza de historial por estado del
// marcador/expulsiones extremas.
//
// Un dato técnico que confirma que la infraestructura ya sirve tal cual: hay papers que
// modelan corners con Poisson "compuesto" (sobredispersión) en vez de Poisson simple —
// es exactamente lo que ya hace ajustarDistribucion() eligiendo entre Poisson y
// Binomial Negativa según la varianza real. No hace falta nada nuevo ahí.

const { getStore } = require("@netlify/blobs");
const stats = require("./predictor-stats");
const { LIGAS_OBJETIVO, claveIndiceEquipo, claveFixture, esDerbi } = require("./partidos-comun");
const { obtenerHistoricoParaLineaJusta } = require("./calibracion-historica");

const LAMBDA_DECAY_DEFAULT = 0.02;
const K_SHRINKAGE_LOCALIA = 6;
const K_SHRINKAGE_H2H = 6;
const N_SIMULACIONES = 10000;
const VENTANA_PARTIDOS = 40;
const STAT_TIPO = "Corner Kicks";

async function calcularPrediccion({ fixtureId, homeId, awayId, kickoff, leagueId, headers, lambdaOverride, usarH2H }) {
  if (leagueId && !LIGAS_OBJETIVO.includes(Number(leagueId))) {
    return {
      fixtureId, market: "corners", model_version: stats.MODEL_VERSION_CORNERS,
      error: "liga_no_soportada",
      message: "El Predictor de Líneas solo está disponible para Liga Profesional Argentina, Premier League, Serie A y La Liga por ahora."
    };
  }

  const kickoffTime = new Date(kickoff).getTime();
  const lambda = (lambdaOverride !== undefined && lambdaOverride !== null && lambdaOverride !== "") ? Number(lambdaOverride) : LAMBDA_DECAY_DEFAULT;
  const partidoEsDerbi = esDerbi(homeId, awayId);
  const storePartidos = getStore("partidos-completos");

  const [pasadosHome, pasadosAway, pasadosH2H] = await Promise.all([
    obtenerHistorialEquipo(storePartidos, homeId, kickoffTime, VENTANA_PARTIDOS),
    obtenerHistorialEquipo(storePartidos, awayId, kickoffTime, VENTANA_PARTIDOS),
    obtenerH2H(storePartidos, homeId, awayId, kickoffTime)
  ]);

  const serieHome = construirSerie(pasadosHome, homeId);
  const serieAway = construirSerie(pasadosAway, awayId);
  const serieH2H = (usarH2H === "no") ? [] : construirSerieTotal(pasadosH2H);

  const fHome = calcularTasasConLocalia(serieHome, kickoff, lambda, "local");
  const fAway = calcularTasasConLocalia(serieAway, kickoff, lambda, "visitante");

  if (!fHome.n || !fAway.n) {
    return {
      fixtureId, market: "corners", model_version: stats.MODEL_VERSION_CORNERS,
      error: "insufficient_data",
      message: "No hay suficientes partidos con datos de corners para uno de los dos equipos en nuestra base todavía.",
      data_window: { home_matches_used: fHome.n, away_matches_used: fAway.n }
    };
  }

  const referencia = (fHome.propios + fAway.propios + fHome.recibidos + fAway.recibidos) / 4;
  const homeAjustadoPorRival = fHome.propios * (fAway.recibidos / referencia);
  const awayAjustadoPorRival = fAway.propios * (fHome.recibidos / referencia);
  const expectativaEquipos = homeAjustadoPorRival + awayAjustadoPorRival;

  let expectativaFinal = expectativaEquipos;
  let h2hInfo = null;
  if (serieH2H.length) {
    const pesosH2H = stats.pesosDecaimiento(serieH2H.map(x => x.fecha), kickoff, lambda);
    const promH2H = stats.mediaPonderada(serieH2H.map(x => x.total), pesosH2H);
    const nH2HEfectivo = stats.muestraEfectiva(pesosH2H);
    expectativaFinal = stats.shrinkage(promH2H, expectativaEquipos, nH2HEfectivo, K_SHRINKAGE_H2H);
    h2hInfo = {
      matches_used: serieH2H.length, effective_sample: Number(nH2HEfectivo.toFixed(1)),
      avg_corners_h2h: Number(promH2H.toFixed(2)),
      weight_applied: Number((nH2HEfectivo / (nH2HEfectivo + K_SHRINKAGE_H2H)).toFixed(2))
    };
  }

  const pesosHome = stats.pesosDecaimiento(serieHome.map(x => x.fecha), kickoff, lambda);
  const pesosAway = stats.pesosDecaimiento(serieAway.map(x => x.fecha), kickoff, lambda);
  const totalesHome = serieHome.map(x => x.propios + x.rival);
  const totalesAway = serieAway.map(x => x.propios + x.rival);
  const varHome = stats.varianzaPonderada(totalesHome, pesosHome, stats.mediaPonderada(totalesHome, pesosHome));
  const varAway = stats.varianzaPonderada(totalesAway, pesosAway, stats.mediaPonderada(totalesAway, pesosAway));
  const varianzaEstimada = (varHome !== null && varAway !== null) ? (varHome + varAway) / 2 : expectativaFinal;

  const ajusteDist = stats.ajustarDistribucion(expectativaFinal, varianzaEstimada);
  const semilla = stats.semillaDesdeTexto(`corners:${fixtureId}:${stats.MODEL_VERSION_CORNERS}:${expectativaFinal.toFixed(4)}:${varianzaEstimada.toFixed(4)}`);
  const muestras = stats.simularDistribucion(ajusteDist, N_SIMULACIONES, semilla);
  const resumen = stats.resumenDistribucion(muestras);
  const histograma = stats.calcularHistograma(muestras);
  const { lineaJusta, lineas } = stats.calcularLineasYProbabilidades(muestras, resumen.media);

  const nEfectivoEquipos = stats.muestraEfectivaCombinada(stats.muestraEfectiva(pesosHome), stats.muestraEfectiva(pesosAway));
  const puntajeMuestra = Math.min(1, nEfectivoEquipos / 15);
  const confianzaScore = 0.7 * puntajeMuestra + 0.15 * (ajusteDist.sobredispersion ? 1 : 0.6) + 0.15 * (serieH2H.length ? 1 : 0.7);
  const confianzaLabel = confianzaScore >= 0.7 ? "Alta" : (confianzaScore >= 0.4 ? "Media" : "Reducida");

  const factores = [];
  factores.push(`${fHome.n} partidos de ${fHome.nombreCondicion} considerados (de local hoy) — ${fHome.propios.toFixed(1)} corners/partido, permite ${fHome.recibidos.toFixed(1)}${fHome.usoShrinkage ? ` (ajustado por muestra chica de local: ${fHome.nCondicion} partidos, ${fHome.nEfectivo.toFixed(1)} efectivos)` : ""}.`);
  factores.push(`${fAway.n} partidos considerados (de visitante hoy) — ${fAway.propios.toFixed(1)} corners/partido, permite ${fAway.recibidos.toFixed(1)}${fAway.usoShrinkage ? ` (ajustado por muestra chica de visitante: ${fAway.nCondicion} partidos, ${fAway.nEfectivo.toFixed(1)} efectivos)` : ""}.`);
  if (h2hInfo) {
    factores.push(`H2H: ${h2hInfo.matches_used} enfrentamientos directos con datos, promedian ${h2hInfo.avg_corners_h2h} corners — incorporado con un peso de ${(h2hInfo.weight_applied * 100).toFixed(0)}%.`);
  } else {
    factores.push("Sin enfrentamientos directos con datos disponibles — no se aplicó ajuste de H2H.");
  }
  factores.push("Sin ajuste de árbitro ni de clásico en este mercado — no hay evidencia de que influyan en la cantidad de corners.");
  factores.push(`Distribución elegida: ${ajusteDist.tipo === "binomial_negativa" ? "Binomial Negativa" : "Poisson"}.`);
  if (confianzaScore < 0.4) factores.push("Confianza reducida por insuficiencia de datos.");

  const historico = await obtenerHistoricoParaLineaJusta("corners", lineaJusta, lineas);

  return {
    fixtureId, market: "corners", model: "corners-negbinom-poisson", model_version: stats.MODEL_VERSION_CORNERS,
    timestamp: new Date().toISOString(),
    expected_value: resumen.media, median: resumen.mediana, mode: resumen.moda, std_dev: resumen.desvio,
    percentiles: resumen.percentiles, fair_line: lineaJusta,
    distribution_type: ajusteDist.tipo, lines: lineas, distribution_histogram: histograma,
    confidence: historico
      ? { historico_pct: historico.porcentajeHistorico, historico_muestra: historico.muestra, historico_muestra_chica: historico.muestraChica, rango: historico.rango }
      : { score: Number(confianzaScore.toFixed(2)), label: confianzaLabel },
    features_used: {
      home_corners_for_per_match: Number(fHome.propios.toFixed(2)), home_corners_against_per_match: Number(fHome.recibidos.toFixed(2)),
      away_corners_for_per_match: Number(fAway.propios.toFixed(2)), away_corners_against_per_match: Number(fAway.recibidos.toFixed(2)),
      reference_baseline: Number(referencia.toFixed(2)),
      home_condition_specific_sample: fHome.nCondicion, away_condition_specific_sample: fAway.nCondicion
    },
    data_window: {
      home_matches_used: fHome.n, away_matches_used: fAway.n,
      home_effective_sample: Number(stats.muestraEfectiva(pesosHome).toFixed(1)),
      away_effective_sample: Number(stats.muestraEfectiva(pesosAway).toFixed(1)),
      lambda_decay: lambda, window_requested: VENTANA_PARTIDOS, fuente: "base propia"
    },
    referee_adjustment: null,
    opponent_adjustment: { home_adjusted: Number(homeAjustadoPorRival.toFixed(2)), away_adjusted: Number(awayAjustadoPorRival.toFixed(2)) },
    h2h_adjustment: h2hInfo,
    venue_adjustment: null,
    context_adjustment: { is_derby: partidoEsDerbi, derby_list_scope: "Argentina, Inglaterra, Italia, España", applied: false },
    context_info: null,
    explanation: factores,
    look_ahead_safe: true
  };
}

// ---------- Lectura de nuestra base propia ----------

async function obtenerHistorialEquipo(store, teamId, kickoffTime, limite) {
  const indice = await store.get(claveIndiceEquipo(teamId), { type: "json" }).catch(() => null) || [];
  const idsPasados = indice.filter(e => new Date(e.fecha).getTime() < kickoffTime).slice(0, limite).map(e => e.fixtureId);
  const partidos = await Promise.all(idsPasados.map(id => store.get(claveFixture(id), { type: "json" }).catch(() => null)));
  return partidos.filter(Boolean);
}

async function obtenerH2H(store, homeId, awayId, kickoffTime) {
  const indiceHome = await store.get(claveIndiceEquipo(homeId), { type: "json" }).catch(() => null) || [];
  const idsH2H = indiceHome
    .filter(e => String(e.rivalId) === String(awayId) && new Date(e.fecha).getTime() < kickoffTime)
    .slice(0, 20)
    .map(e => e.fixtureId);
  const partidos = await Promise.all(idsH2H.map(id => store.get(claveFixture(id), { type: "json" }).catch(() => null)));
  return partidos.filter(Boolean);
}

function valorEstadistica(statisticsEquipo) {
  if (!statisticsEquipo) return null;
  const entrada = statisticsEquipo.find(s => s.type === STAT_TIPO);
  return entrada && entrada.value !== null ? Number(entrada.value) : null;
}

function construirSerie(partidosCompletos, teamId) {
  const serie = [];
  partidosCompletos.forEach(item => {
    if (!item.statistics || item.statistics.length < 2) return;
    const esLocal = String(item.teams.home.id) === String(teamId);
    const statsPropias = item.statistics.find(s => String(s.team.id) === String(teamId));
    const statsRival = item.statistics.find(s => String(s.team.id) !== String(teamId));
    const propios = valorEstadistica(statsPropias ? statsPropias.statistics : null);
    const rival = valorEstadistica(statsRival ? statsRival.statistics : null);
    if (propios === null || rival === null) return;
    serie.push({ fecha: item.fixture.date, propios, rival, esLocal });
  });
  return serie;
}

function construirSerieTotal(partidosCompletos) {
  const serie = [];
  partidosCompletos.forEach(item => {
    if (!item.statistics || item.statistics.length < 2) return;
    const vals = item.statistics.map(s => valorEstadistica(s.statistics)).filter(v => v !== null);
    if (vals.length < 2) return;
    serie.push({ fecha: item.fixture.date, total: vals[0] + vals[1] });
  });
  return serie;
}

function calcularTasasConLocalia(serie, kickoff, lambda, condicion) {
  if (!serie.length) return { n: 0, propios: null, recibidos: null, nCondicion: 0, nombreCondicion: condicion, usoShrinkage: false, nEfectivo: 0 };

  const pesosGeneral = stats.pesosDecaimiento(serie.map(x => x.fecha), kickoff, lambda);
  const propiosGeneral = stats.mediaPonderada(serie.map(x => x.propios), pesosGeneral);
  const recibidosGeneral = stats.mediaPonderada(serie.map(x => x.rival), pesosGeneral);

  const filtro = condicion === "local" ? x => x.esLocal : x => !x.esLocal;
  const serieCond = serie.filter(filtro);

  if (!serieCond.length) {
    return { n: serie.length, propios: propiosGeneral, recibidos: recibidosGeneral, nCondicion: 0, nombreCondicion: condicion, usoShrinkage: false, nEfectivo: 0 };
  }

  const pesosCond = stats.pesosDecaimiento(serieCond.map(x => x.fecha), kickoff, lambda);
  const nEfectivoCond = stats.muestraEfectiva(pesosCond);
  const propiosCond = stats.mediaPonderada(serieCond.map(x => x.propios), pesosCond);
  const recibidosCond = stats.mediaPonderada(serieCond.map(x => x.rival), pesosCond);

  const propios = stats.shrinkage(propiosCond, propiosGeneral, nEfectivoCond, K_SHRINKAGE_LOCALIA);
  const recibidos = stats.shrinkage(recibidosCond, recibidosGeneral, nEfectivoCond, K_SHRINKAGE_LOCALIA);

  return {
    n: serie.length, propios, recibidos, nCondicion: serieCond.length,
    nombreCondicion: condicion, usoShrinkage: nEfectivoCond < K_SHRINKAGE_LOCALIA * 2,
    nEfectivo: nEfectivoCond
  };
}

module.exports = { calcularPrediccion, valorEstadistica };
