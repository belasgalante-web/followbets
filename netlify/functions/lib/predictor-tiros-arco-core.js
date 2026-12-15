// Núcleo de cálculo del Predictor de Líneas — mercado Tiros al Arco, v1.
//
// Estructura base igual a Tiros totales (rival + localía + H2H, sin árbitro, sin
// ajuste de clásico — etiquetado para análisis, no aplicado). La diferencia real con
// Tiros totales: acá SÍ incorporamos xG como factor, porque la literatura y el sentido
// común coinciden en que Tiros al Arco mide calidad de ocasión, no solo volumen —
// mucho más parecido a Goles que a Tiros totales en ese sentido.
//
// xG entra MEZCLADO con el promedio histórico de tiros al arco mediante shrinkage
// (mismo mecanismo que usamos para H2H/localía/árbitro en el resto del proyecto — más
// peso propio cuanta más muestra efectiva de xG tenga el equipo, no un promedio fijo),
// no reemplazándolo — confirmado que existe en las 4 ligas (con algunos huecos en
// Liga Profesional Argentina, manejados como dato faltante caso por caso, igual que
// cualquier otra estadística con cobertura incompleta).
//
// El parámetro "usarXg" permite desactivarlo por completo para poder comparar con/sin
// xG en el backtest antes de confirmar que de verdad ayuda — mismo criterio que
// usamos con la fórmula de rival en Tiros totales (Remates).

const { getStore } = require("@netlify/blobs");
const stats = require("./predictor-stats");
const { LIGAS_OBJETIVO, claveIndiceEquipo, claveFixture, esDerbi } = require("./partidos-comun");
const { obtenerHistoricoParaLineaJusta } = require("./calibracion-historica");

const LAMBDA_DECAY_DEFAULT = 0.02;
const K_SHRINKAGE_LOCALIA = 6;
const K_SHRINKAGE_H2H = 6;
const K_SHRINKAGE_XG = 8; // no validado todavía con datos propios — punto de partida razonable, mismo orden que los otros K
const N_SIMULACIONES = 10000;
const VENTANA_PARTIDOS = 40;
const STAT_TIPO = "Shots on Goal";
const STAT_TIPO_XG = "expected_goals";

async function calcularPrediccion({ fixtureId, homeId, awayId, kickoff, leagueId, headers, usarXg, lambdaOverride, usarH2H }) {
  if (leagueId && !LIGAS_OBJETIVO.includes(Number(leagueId))) {
    return {
      fixtureId, market: "tiros_arco", model_version: stats.MODEL_VERSION_TIROS_ARCO,
      error: "liga_no_soportada",
      message: "El Predictor de Líneas solo está disponible para Liga Profesional Argentina, Premier League, Serie A y La Liga por ahora."
    };
  }
  const usarXgFinal = usarXg !== "no"; // por defecto SÍ se usa, salvo que se pida explícitamente que no

  const kickoffTime = new Date(kickoff).getTime();
  const lambda = (lambdaOverride !== undefined && lambdaOverride !== null && lambdaOverride !== "") ? Number(lambdaOverride) : LAMBDA_DECAY_DEFAULT;
  const partidoEsDerbi = esDerbi(homeId, awayId);
  const storePartidos = getStore("partidos-completos");

  const [pasadosHome, pasadosAway, pasadosH2H] = await Promise.all([
    obtenerHistorialEquipo(storePartidos, homeId, kickoffTime, VENTANA_PARTIDOS),
    obtenerHistorialEquipo(storePartidos, awayId, kickoffTime, VENTANA_PARTIDOS),
    obtenerH2H(storePartidos, homeId, awayId, kickoffTime)
  ]);

  const serieHome = construirSerie(pasadosHome, homeId, STAT_TIPO);
  const serieAway = construirSerie(pasadosAway, awayId, STAT_TIPO);
  const serieH2H = (usarH2H === "no") ? [] : construirSerieTotal(pasadosH2H, STAT_TIPO);

  const fHome = calcularTasasConLocalia(serieHome, kickoff, lambda, "local");
  const fAway = calcularTasasConLocalia(serieAway, kickoff, lambda, "visitante");

  if (!fHome.n || !fAway.n) {
    return {
      fixtureId, market: "tiros_arco", model_version: stats.MODEL_VERSION_TIROS_ARCO,
      error: "insufficient_data",
      message: "No hay suficientes partidos con datos de tiros al arco para uno de los dos equipos en nuestra base todavía.",
      data_window: { home_matches_used: fHome.n, away_matches_used: fAway.n }
    };
  }

  // ---- xG: mismo cálculo de tasas con localía, sobre la serie de xG en vez de tiros
  // al arco. Si a un equipo le falta el dato de xG en demasiados partidos, simplemente
  // no se mezcla para ese equipo puntual (fHomeXg.n===0) — no rompe el cálculo.
  let fHomeXg = { n: 0 }, fAwayXg = { n: 0 }, xgInfo = null;
  if (usarXgFinal) {
    const serieHomeXg = construirSerie(pasadosHome, homeId, STAT_TIPO_XG);
    const serieAwayXg = construirSerie(pasadosAway, awayId, STAT_TIPO_XG);
    fHomeXg = calcularTasasConLocalia(serieHomeXg, kickoff, lambda, "local");
    fAwayXg = calcularTasasConLocalia(serieAwayXg, kickoff, lambda, "visitante");
  }

  // Ajuste por rival — igual que Tiros totales, pero "propios"/"recibidos" de cada
  // equipo son una mezcla 50/50 entre su propio historial de tiros al arco y su
  // historial de xG (convertido a la misma unidad), cuando ambos datos existen.
  const referencia = (fHome.propios + fAway.propios + fHome.recibidos + fAway.recibidos) / 4;
  let referenciaXg = null, conversionXgATirosArco = null;
  if (fHomeXg.n && fAwayXg.n) {
    referenciaXg = (fHomeXg.propios + fAwayXg.propios + fHomeXg.recibidos + fAwayXg.recibidos) / 4;
    conversionXgATirosArco = referencia / referenciaXg; // "tiros al arco por unidad de xG", para estas dos plantillas
  }

  const mezclarConXg = (valorPropio, valorXg, nEfectivoXg) => {
    if (conversionXgATirosArco === null || valorXg === null || valorXg === undefined) return valorPropio;
    const valorXgConvertido = valorXg * conversionXgATirosArco;
    // Shrinkage real (mismo patrón que H2H/localía/árbitro en el resto del proyecto),
    // no un promedio fijo — cuanta menos muestra propia tenga el xG de este equipo en
    // esta condición, más se apoya en el historial de tiros al arco; cuanta más
    // muestra, más peso gana por derecho propio.
    return stats.shrinkage(valorXgConvertido, valorPropio, nEfectivoXg, K_SHRINKAGE_XG);
  };

  const homePropiosFinal = mezclarConXg(fHome.propios, fHomeXg.n ? fHomeXg.propios : null, fHomeXg.nEfectivo || 0);
  const homeRecibidosFinal = mezclarConXg(fHome.recibidos, fHomeXg.n ? fHomeXg.recibidos : null, fHomeXg.nEfectivo || 0);
  const awayPropiosFinal = mezclarConXg(fAway.propios, fAwayXg.n ? fAwayXg.propios : null, fAwayXg.nEfectivo || 0);
  const awayRecibidosFinal = mezclarConXg(fAway.recibidos, fAwayXg.n ? fAwayXg.recibidos : null, fAwayXg.nEfectivo || 0);

  if (conversionXgATirosArco !== null) {
    xgInfo = {
      used: true,
      home_xg_for_per_match: Number(fHomeXg.propios.toFixed(2)), home_xg_against_per_match: Number(fHomeXg.recibidos.toFixed(2)),
      away_xg_for_per_match: Number(fAwayXg.propios.toFixed(2)), away_xg_against_per_match: Number(fAwayXg.recibidos.toFixed(2)),
      conversion_ratio_sot_per_xg: Number(conversionXgATirosArco.toFixed(3)),
      home_xg_effective_sample: Number((fHomeXg.nEfectivo || 0).toFixed(1)), away_xg_effective_sample: Number((fAwayXg.nEfectivo || 0).toFixed(1)),
      blend: "shrinkage según muestra efectiva propia del xG (no un promedio fijo)"
    };
  }

  const homeAjustadoPorRival = homePropiosFinal * (awayRecibidosFinal / referencia);
  const awayAjustadoPorRival = awayPropiosFinal * (homeRecibidosFinal / referencia);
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
      avg_sot_h2h: Number(promH2H.toFixed(2)),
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
  const semilla = stats.semillaDesdeTexto(`tiros_arco:${fixtureId}:${stats.MODEL_VERSION_TIROS_ARCO}:${usarXgFinal}:${expectativaFinal.toFixed(4)}:${varianzaEstimada.toFixed(4)}`);
  const muestras = stats.simularDistribucion(ajusteDist, N_SIMULACIONES, semilla);
  const resumen = stats.resumenDistribucion(muestras);
  const histograma = stats.calcularHistograma(muestras);
  const { lineaJusta, lineas } = stats.calcularLineasYProbabilidades(muestras, resumen.media);

  const nEfectivoEquipos = stats.muestraEfectivaCombinada(stats.muestraEfectiva(pesosHome), stats.muestraEfectiva(pesosAway));
  const puntajeMuestra = Math.min(1, nEfectivoEquipos / 15);
  const confianzaScore = 0.7 * puntajeMuestra + 0.15 * (ajusteDist.sobredispersion ? 1 : 0.6) + 0.15 * (serieH2H.length ? 1 : 0.7);
  const confianzaLabel = confianzaScore >= 0.7 ? "Alta" : (confianzaScore >= 0.4 ? "Media" : "Reducida");

  const factores = [];
  factores.push(`${fHome.n} partidos de ${fHome.nombreCondicion} considerados (de local hoy) — ${fHome.propios.toFixed(1)} tiros al arco/partido, permite ${fHome.recibidos.toFixed(1)}${fHome.usoShrinkage ? ` (ajustado por muestra chica de local: ${fHome.nCondicion} partidos, ${fHome.nEfectivo.toFixed(1)} efectivos)` : ""}.`);
  factores.push(`${fAway.n} partidos considerados (de visitante hoy) — ${fAway.propios.toFixed(1)} tiros al arco/partido, permite ${fAway.recibidos.toFixed(1)}${fAway.usoShrinkage ? ` (ajustado por muestra chica de visitante: ${fAway.nCondicion} partidos, ${fAway.nEfectivo.toFixed(1)} efectivos)` : ""}.`);
  if (xgInfo) {
    factores.push(`xG considerado como factor secundario: local promedia ${xgInfo.home_xg_for_per_match} xG/partido, visitante ${xgInfo.away_xg_for_per_match} — con shrinkage según su propia muestra efectiva (local: ${xgInfo.home_xg_effective_sample}, visitante: ${xgInfo.away_xg_effective_sample}). En pruebas propias no mostró un cambio medible respecto de no usarlo.`);
  } else if (usarXgFinal) {
    factores.push("Sin suficiente dato de xG para uno de los dos equipos — se usó solo el historial de tiros al arco.");
  } else {
    factores.push("xG desactivado para este cálculo (diagnóstico).");
  }
  if (h2hInfo) {
    factores.push(`H2H: ${h2hInfo.matches_used} enfrentamientos directos con datos, promedian ${h2hInfo.avg_sot_h2h} tiros al arco — incorporado con un peso de ${(h2hInfo.weight_applied * 100).toFixed(0)}%.`);
  } else {
    factores.push("Sin enfrentamientos directos con datos disponibles — no se aplicó ajuste de H2H.");
  }
  factores.push("Sin ajuste de árbitro ni de clásico en este mercado — no hay evidencia de que influyan en la cantidad de tiros al arco.");
  factores.push(`Distribución elegida: ${ajusteDist.tipo === "binomial_negativa" ? "Binomial Negativa" : "Poisson"}.`);
  if (confianzaScore < 0.4) factores.push("Confianza reducida por insuficiencia de datos.");

  const historico = await obtenerHistoricoParaLineaJusta("tiros_arco", lineaJusta, lineas);

  return {
    fixtureId, market: "tiros_arco", model: "tiros-arco-negbinom-poisson", model_version: stats.MODEL_VERSION_TIROS_ARCO,
    timestamp: new Date().toISOString(),
    expected_value: resumen.media, median: resumen.mediana, mode: resumen.moda, std_dev: resumen.desvio,
    percentiles: resumen.percentiles, fair_line: lineaJusta,
    distribution_type: ajusteDist.tipo, lines: lineas, distribution_histogram: histograma,
    confidence: historico
      ? { historico_pct: historico.porcentajeHistorico, historico_muestra: historico.muestra, historico_muestra_chica: historico.muestraChica, rango: historico.rango }
      : { score: Number(confianzaScore.toFixed(2)), label: confianzaLabel },
    features_used: {
      home_sot_for_per_match: Number(fHome.propios.toFixed(2)), home_sot_against_per_match: Number(fHome.recibidos.toFixed(2)),
      away_sot_for_per_match: Number(fAway.propios.toFixed(2)), away_sot_against_per_match: Number(fAway.recibidos.toFixed(2)),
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
    xg_adjustment: xgInfo,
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

function valorEstadistica(statisticsEquipo, tipo) {
  if (!statisticsEquipo) return null;
  const entrada = statisticsEquipo.find(s => s.type === tipo);
  return entrada && entrada.value !== null ? Number(entrada.value) : null;
}

function construirSerie(partidosCompletos, teamId, tipo) {
  const serie = [];
  partidosCompletos.forEach(item => {
    if (!item.statistics || item.statistics.length < 2) return;
    const esLocal = String(item.teams.home.id) === String(teamId);
    const statsPropias = item.statistics.find(s => String(s.team.id) === String(teamId));
    const statsRival = item.statistics.find(s => String(s.team.id) !== String(teamId));
    const propios = valorEstadistica(statsPropias ? statsPropias.statistics : null, tipo);
    const rival = valorEstadistica(statsRival ? statsRival.statistics : null, tipo);
    if (propios === null || rival === null) return;
    serie.push({ fecha: item.fixture.date, propios, rival, esLocal });
  });
  return serie;
}

function construirSerieTotal(partidosCompletos, tipo) {
  const serie = [];
  partidosCompletos.forEach(item => {
    if (!item.statistics || item.statistics.length < 2) return;
    const vals = item.statistics.map(s => valorEstadistica(s.statistics, tipo)).filter(v => v !== null);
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

module.exports = { calcularPrediccion, valorEstadistica: (s) => valorEstadistica(s, STAT_TIPO) };
