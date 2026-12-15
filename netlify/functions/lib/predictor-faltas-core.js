// Núcleo de cálculo del Predictor de Líneas — mercado Faltas (v4).
// Extraído de predictor-faltas.js para que la predicción "en vivo" y el backtesting
// usen EXACTAMENTE la misma lógica — nunca dos implementaciones que se puedan
// desincronizar entre sí.
//
// A partir de v4: el historial de equipos y el H2H salen de NUESTRA PROPIA BASE
// (partidos-completos, ver lib/partidos-comun.js) en vez de pedirle todo a la API en
// cada predicción — así se termina el problema de rate limit del backtesting, y las
// predicciones son casi instantáneas. Por eso el predictor ahora solo funciona para
// las 4 ligas que tenemos en nuestra base (ver LIGAS_OBJETIVO). El árbitro sigue
// saliendo de su propio store de siempre (arbitros), y racha/clima siguen siendo
// pedidos en vivo (son informativos, no tiene sentido guardarlos históricamente).
//
// Reglas duras (no negociables, ver documento de diseño):
// 1. Todo dato usado tiene que tener fecha ANTERIOR al kickoff del partido a predecir.
// 2. Nada de promedios simples entre equipo+equipo+árbitro — se arma una expectativa
//    conjunta con ajuste por rival y shrinkage de árbitro/H2H/clásico.
// 3. Si falta un dato, se documenta como faltante — nunca se inventa un número.

const { getStore } = require("@netlify/blobs");
const { resolverClave } = require("./arbitros-comun");
const MAPEO = require("./arbitros-mapeo");
const stats = require("./predictor-stats");
const { LIGAS_OBJETIVO, claveIndiceEquipo, claveFixture, esDerbi } = require("./partidos-comun");
const { obtenerHistoricoParaLineaJusta } = require("./calibracion-historica");

const BASE_URL = "https://v3.football.api-sports.io";
const LAMBDA_DECAY_DEFAULT = 0.02;
const K_SHRINKAGE_RIVAL = 8;
const K_SHRINKAGE_ARBITRO = 10;
const K_SHRINKAGE_LOCALIA = 6;
const K_SHRINKAGE_H2H = 6;
const K_SHRINKAGE_ARBITRO_DERBI = 4;
const K_SHRINKAGE_ARBITRO_COMP = 5;
const N_SIMULACIONES = 10000;
const VENTANA_PARTIDOS = 40;

// omitirInformativo=true salta racha/clima (no afectan el cálculo, y en backtesting
// solo consumirían tiempo sin aportar a la comparación contra el resultado real).
async function calcularPrediccion({ fixtureId, homeId, awayId, kickoff, referee, leagueId, city, headers, omitirInformativo, lambdaOverride, usarH2H }) {
  if (leagueId && !LIGAS_OBJETIVO.includes(Number(leagueId))) {
    return {
      fixtureId, market: "faltas", model_version: stats.MODEL_VERSION,
      error: "liga_no_soportada",
      message: "El Predictor de Líneas solo está disponible para Liga Profesional Argentina, Premier League, Serie A y La Liga por ahora."
    };
  }

  const kickoffTime = new Date(kickoff).getTime();
  const lambda = (lambdaOverride !== undefined && lambdaOverride !== null && lambdaOverride !== "") ? Number(lambdaOverride) : LAMBDA_DECAY_DEFAULT;
  const partidoEsDerbi = esDerbi(homeId, awayId);
  const storePartidos = getStore("partidos-completos");

  // ---- Paso 1: historial de cada equipo + H2H, todo desde NUESTRA base ----
  const [pasadosHome, pasadosAway, pasadosH2H] = await Promise.all([
    obtenerHistorialEquipo(storePartidos, homeId, kickoffTime, VENTANA_PARTIDOS),
    obtenerHistorialEquipo(storePartidos, awayId, kickoffTime, VENTANA_PARTIDOS),
    obtenerH2H(storePartidos, homeId, awayId, kickoffTime)
  ]);

  const pedidosInformativos = [
    omitirInformativo ? Promise.resolve([]) : fetchStandingsGrupos(leagueId, headers).catch(() => []),
    omitirInformativo ? Promise.resolve(null) : fetchClima(city, kickoff).catch(() => null)
  ];
  const [gruposStandings, clima] = await Promise.all(pedidosInformativos);
  const formaHome = extraerForma(gruposStandings, homeId);
  const formaAway = extraerForma(gruposStandings, awayId);

  const serieHome = construirSerieFaltas(pasadosHome, homeId);
  const serieAway = construirSerieFaltas(pasadosAway, awayId);
  const serieH2H = (usarH2H === "no") ? [] : construirSerieFaltasTotal(pasadosH2H);

  let serieArbitro = [], serieArbitroDerbi = [], serieArbitroCompetencia = [];
  let arbitroNombreMostrar = null, arbitroMapeado = false;
  if (referee) {
    const nombreCrudo = referee.split(",")[0].trim();
    const { clave, mapeado } = resolverClave(nombreCrudo);
    arbitroMapeado = mapeado;
    arbitroNombreMostrar = mapeado ? MAPEO[clave.replace("arbitro:", "")][0] : nombreCrudo;
    const arbStore = getStore("arbitros");
    try {
      const historialArbCompleto = await arbStore.get(clave, { type: "json" }) || [];
      const conDatos = historialArbCompleto.filter(pp =>
        pp.faltasLocal !== null && pp.faltasVisitante !== null && new Date(pp.fecha).getTime() < kickoffTime
      );
      serieArbitro = conDatos.map(pp => ({ fecha: pp.fecha, faltas: (pp.faltasLocal || 0) + (pp.faltasVisitante || 0) }));
      if (partidoEsDerbi) {
        serieArbitroDerbi = conDatos
          .filter(pp => esDerbi(pp.equipoLocalId, pp.equipoVisitanteId))
          .map(pp => ({ fecha: pp.fecha, faltas: (pp.faltasLocal || 0) + (pp.faltasVisitante || 0) }));
      }
      if (leagueId) {
        serieArbitroCompetencia = conDatos
          .filter(pp => String(pp.ligaId) === String(leagueId))
          .map(pp => ({ fecha: pp.fecha, faltas: (pp.faltasLocal || 0) + (pp.faltasVisitante || 0) }));
      }
    } catch (e) { /* sin historial guardado para este árbitro */ }
  }

  const fHome = calcularTasasConLocalia(serieHome, kickoff, lambda, "local");
  const fAway = calcularTasasConLocalia(serieAway, kickoff, lambda, "visitante");

  if (!fHome.n || !fAway.n) {
    return {
      fixtureId, market: "faltas", model_version: stats.MODEL_VERSION,
      error: "insufficient_data",
      message: "No hay suficientes partidos con datos de faltas para uno de los dos equipos en nuestra base todavía (puede ser que el backfill no haya llegado a este equipo aún).",
      data_window: { home_matches_used: fHome.n, away_matches_used: fAway.n }
    };
  }

  const referencia = (fHome.cometidas + fAway.cometidas + fHome.recibidas + fAway.recibidas) / 4;
  // "referencia" es un promedio POR EQUIPO (~12 faltas). El árbitro, en cambio, promedia
  // faltas TOTALES del partido (ambos equipos sumados, ~24) — hay que compararlo contra
  // una referencia también total, o el factor sale sistemáticamente ~2x inflado.
  const referenciaPartidoTotal = referencia * 2;
  const homeAjustadoPorRival = fHome.cometidas * (fAway.recibidas / referencia);
  const awayAjustadoPorRival = fAway.cometidas * (fHome.recibidas / referencia);
  const expectativaEquipos = homeAjustadoPorRival + awayAjustadoPorRival;

  let expectativaConH2H = expectativaEquipos;
  let h2hInfo = null;
  if (serieH2H.length) {
    const pesosH2H = stats.pesosDecaimiento(serieH2H.map(x => x.fecha), kickoff, lambda);
    const promH2H = stats.mediaPonderada(serieH2H.map(x => x.total), pesosH2H);
    const nH2HEfectivo = stats.muestraEfectiva(pesosH2H);
    expectativaConH2H = stats.shrinkage(promH2H, expectativaEquipos, nH2HEfectivo, K_SHRINKAGE_H2H);
    h2hInfo = {
      matches_used: serieH2H.length, effective_sample: Number(nH2HEfectivo.toFixed(1)),
      avg_fouls_h2h: Number(promH2H.toFixed(2)),
      weight_applied: Number((nH2HEfectivo / (nH2HEfectivo + K_SHRINKAGE_H2H)).toFixed(2))
    };
  }

  const nArbitro = serieArbitro.length;
  let factorArbitro = 1, promArbitro = null, nArbitroEfectivo = 0;
  let usoPromedioDerbi = false, promArbitroDerbiCrudo = null;
  let usoPromedioCompetencia = false, promArbitroCompCrudo = null;
  if (nArbitro > 0) {
    const pesosArb = stats.pesosDecaimiento(serieArbitro.map(x => x.fecha), kickoff, lambda);
    const promArbitroGeneral = stats.mediaPonderada(serieArbitro.map(x => x.faltas), pesosArb);
    nArbitroEfectivo = stats.muestraEfectiva(pesosArb);
    promArbitro = promArbitroGeneral;

    if (partidoEsDerbi && serieArbitroDerbi.length) {
      const pesosDerbi = stats.pesosDecaimiento(serieArbitroDerbi.map(x => x.fecha), kickoff, lambda);
      promArbitroDerbiCrudo = stats.mediaPonderada(serieArbitroDerbi.map(x => x.faltas), pesosDerbi);
      const nDerbiEfectivo = stats.muestraEfectiva(pesosDerbi);
      promArbitro = stats.shrinkage(promArbitroDerbiCrudo, promArbitroGeneral, nDerbiEfectivo, K_SHRINKAGE_ARBITRO_DERBI);
      usoPromedioDerbi = true;
    } else if (serieArbitroCompetencia.length) {
      const pesosComp = stats.pesosDecaimiento(serieArbitroCompetencia.map(x => x.fecha), kickoff, lambda);
      promArbitroCompCrudo = stats.mediaPonderada(serieArbitroCompetencia.map(x => x.faltas), pesosComp);
      const nCompEfectivo = stats.muestraEfectiva(pesosComp);
      promArbitro = stats.shrinkage(promArbitroCompCrudo, promArbitroGeneral, nCompEfectivo, K_SHRINKAGE_ARBITRO_COMP);
      usoPromedioCompetencia = true;
    }

    const factorCrudo = promArbitro / referenciaPartidoTotal;
    factorArbitro = stats.shrinkage(factorCrudo, 1, nArbitroEfectivo, K_SHRINKAGE_ARBITRO);
  }

  const expectativaFinal = expectativaConH2H * factorArbitro;

  const pesosHome = stats.pesosDecaimiento(serieHome.map(x => x.fecha), kickoff, lambda);
  const pesosAway = stats.pesosDecaimiento(serieAway.map(x => x.fecha), kickoff, lambda);
  const totalesHome = serieHome.map(x => x.propias + x.rival);
  const totalesAway = serieAway.map(x => x.propias + x.rival);
  const varHome = stats.varianzaPonderada(totalesHome, pesosHome, stats.mediaPonderada(totalesHome, pesosHome));
  const varAway = stats.varianzaPonderada(totalesAway, pesosAway, stats.mediaPonderada(totalesAway, pesosAway));
  const varianzaEstimada = (varHome !== null && varAway !== null) ? (varHome + varAway) / 2 : expectativaFinal;

  const ajusteDist = stats.ajustarDistribucion(expectativaFinal, varianzaEstimada);
  const semilla = stats.semillaDesdeTexto(`${fixtureId}:${stats.MODEL_VERSION}:${expectativaFinal.toFixed(4)}:${varianzaEstimada.toFixed(4)}`);
  const muestras = stats.simularDistribucion(ajusteDist, N_SIMULACIONES, semilla);
  const resumen = stats.resumenDistribucion(muestras);
  const histograma = stats.calcularHistograma(muestras);
  const { lineaJusta, lineas } = stats.calcularLineasYProbabilidades(muestras, resumen.media);

  const nEfectivoEquipos = stats.muestraEfectivaCombinada(stats.muestraEfectiva(pesosHome), stats.muestraEfectiva(pesosAway));
  const puntajeMuestra = Math.min(1, nEfectivoEquipos / 15);
  const puntajeArbitro = Math.min(1, nArbitroEfectivo / 15);
  const confianzaScore = 0.55 * puntajeMuestra + 0.2 * puntajeArbitro + 0.15 * (ajusteDist.sobredispersion ? 1 : 0.6) + 0.1 * (serieH2H.length ? 1 : 0.7);
  const confianzaLabel = confianzaScore >= 0.7 ? "Alta" : (confianzaScore >= 0.4 ? "Media" : "Reducida");

  const factores = [];
  factores.push(`${fHome.n} partidos de ${fHome.nombreCondicion} considerados (de local hoy) — comete ${fHome.cometidas.toFixed(1)} faltas/partido, recibe ${fHome.recibidas.toFixed(1)}${fHome.usoShrinkage ? ` (ajustado con su promedio general por muestra chica jugando de local: ${fHome.nCondicion} partidos, ${fHome.nEfectivo.toFixed(1)} efectivos)` : ""}.`);
  factores.push(`${fAway.n} partidos considerados (de visitante hoy) — comete ${fAway.cometidas.toFixed(1)} faltas/partido, recibe ${fAway.recibidas.toFixed(1)}${fAway.usoShrinkage ? ` (ajustado con su promedio general por muestra chica jugando de visitante: ${fAway.nCondicion} partidos, ${fAway.nEfectivo.toFixed(1)} efectivos)` : ""}.`);
  if (h2hInfo) {
    factores.push(`H2H: ${h2hInfo.matches_used} enfrentamientos directos con datos, promedian ${h2hInfo.avg_fouls_h2h} faltas — se incorporó con un peso de ${(h2hInfo.weight_applied * 100).toFixed(0)}%.`);
  } else {
    factores.push("Sin enfrentamientos directos con datos de faltas disponibles — no se aplicó ajuste de H2H.");
  }
  if (partidoEsDerbi) {
    factores.push(usoPromedioDerbi
      ? `Clásico. El árbitro dirigió clásicos con datos (promedio ${promArbitroDerbiCrudo.toFixed(1)} faltas) — se usó ese promedio con shrinkage.`
      : `Clásico, pero el árbitro no tiene clásicos previos con datos suficientes.`);
  }
  if (usoPromedioCompetencia) {
    factores.push(`El árbitro dirigió partidos con datos en esta misma competición (promedio ${promArbitroCompCrudo.toFixed(1)} faltas) — se usó ese promedio.`);
  }
  if (nArbitro > 0) {
    factores.push(`Árbitro ${arbitroNombreMostrar}: ${promArbitro.toFixed(1)} faltas/partido usadas (muestra efectiva ${nArbitroEfectivo.toFixed(1)}) → factor ${factorArbitro.toFixed(2)}x.`);
  } else {
    factores.push(`Sin historial de árbitro disponible${referee ? ` para "${arbitroNombreMostrar}"` : ""} — factor neutro 1.0x.`);
  }
  factores.push(`Distribución elegida: ${ajusteDist.tipo === "binomial_negativa" ? "Binomial Negativa" : "Poisson"}.`);
  if (formaHome || formaAway) factores.push(`Racha (informativo): local ${formaHome || "s/d"} · visitante ${formaAway || "s/d"}.`);
  if (clima) factores.push(`Clima (informativo): ${clima.temperature_c}°C, ${clima.precipitation_mm}mm, viento ${clima.wind_speed_kmh}km/h.`);
  if (confianzaScore < 0.4) factores.push("Confianza reducida por insuficiencia de datos.");

  const historico = await obtenerHistoricoParaLineaJusta("faltas", lineaJusta, lineas);

  return {
    fixtureId, market: "faltas", model: "faltas-negbinom-poisson", model_version: stats.MODEL_VERSION,
    timestamp: new Date().toISOString(),
    expected_value: resumen.media, median: resumen.mediana, mode: resumen.moda, std_dev: resumen.desvio,
    percentiles: resumen.percentiles, fair_line: lineaJusta,
    distribution_type: ajusteDist.tipo, lines: lineas, distribution_histogram: histograma,
    confidence: historico
      ? { historico_pct: historico.porcentajeHistorico, historico_muestra: historico.muestra, historico_muestra_chica: historico.muestraChica, rango: historico.rango }
      : { score: Number(confianzaScore.toFixed(2)), label: confianzaLabel },
    features_used: {
      home_fouls_committed_per_match: Number(fHome.cometidas.toFixed(2)),
      home_fouls_received_per_match: Number(fHome.recibidas.toFixed(2)),
      away_fouls_committed_per_match: Number(fAway.cometidas.toFixed(2)),
      away_fouls_received_per_match: Number(fAway.recibidas.toFixed(2)),
      reference_baseline: Number(referencia.toFixed(2)),
      reference_baseline_partido_total: Number(referenciaPartidoTotal.toFixed(2)),
      home_condition_specific_sample: fHome.nCondicion, away_condition_specific_sample: fAway.nCondicion
    },
    data_window: {
      home_matches_used: fHome.n, away_matches_used: fAway.n,
      home_effective_sample: Number(stats.muestraEfectiva(pesosHome).toFixed(1)),
      away_effective_sample: Number(stats.muestraEfectiva(pesosAway).toFixed(1)),
      lambda_decay: lambda, window_requested: VENTANA_PARTIDOS, fuente: "base propia"
    },
    referee_adjustment: nArbitro > 0 ? {
      referee: arbitroNombreMostrar, mapped: arbitroMapeado, matches_used: nArbitro,
      effective_sample: Number(nArbitroEfectivo.toFixed(1)), avg_fouls_per_match: Number(promArbitro.toFixed(2)),
      adjustment_factor: Number(factorArbitro.toFixed(3)), used_derby_specific_average: usoPromedioDerbi,
      derby_matches_used: serieArbitroDerbi.length, used_competition_specific_average: usoPromedioCompetencia,
      competition_matches_used: serieArbitroCompetencia.length
    } : null,
    opponent_adjustment: { home_adjusted: Number(homeAjustadoPorRival.toFixed(2)), away_adjusted: Number(awayAjustadoPorRival.toFixed(2)) },
    h2h_adjustment: h2hInfo,
    venue_adjustment: null,
    context_adjustment: { is_derby: partidoEsDerbi, derby_list_scope: "Argentina, Inglaterra, Italia, España" },
    context_info: { form_home: formaHome, form_away: formaAway, weather: clima },
    explanation: factores,
    look_ahead_safe: true
  };
}

// ---------- Lectura de NUESTRA base propia (partidos-completos) ----------

// Últimos N partidos de un equipo, anteriores al kickoff, ya con estadísticas
// incluidas (cada registro guardado trae statistics/players adentro — no hace falta
// ningún pedido extra para conseguirlas).
async function obtenerHistorialEquipo(store, teamId, kickoffTime, limite) {
  const indice = await store.get(claveIndiceEquipo(teamId), { type: "json" }).catch(() => null) || [];
  // El índice ya viene ordenado de más nuevo a más viejo.
  const idsPasados = indice.filter(e => new Date(e.fecha).getTime() < kickoffTime).slice(0, limite).map(e => e.fixtureId);
  const partidos = await Promise.all(idsPasados.map(id => store.get(claveFixture(id), { type: "json" }).catch(() => null)));
  return partidos.filter(Boolean);
}

// H2H: buscamos en TODO el índice del local (no solo su ventana de 40) las entradas
// cuyo rival sea el visitante de hoy — más preciso que depender de que el cruce haya
// caído dentro de los últimos N partidos de cualquiera de los dos equipos.
async function obtenerH2H(store, homeId, awayId, kickoffTime) {
  const indiceHome = await store.get(claveIndiceEquipo(homeId), { type: "json" }).catch(() => null) || [];
  const idsH2H = indiceHome
    .filter(e => String(e.rivalId) === String(awayId) && new Date(e.fecha).getTime() < kickoffTime)
    .slice(0, 20)
    .map(e => e.fixtureId);
  const partidos = await Promise.all(idsH2H.map(id => store.get(claveFixture(id), { type: "json" }).catch(() => null)));
  return partidos.filter(Boolean);
}

function valorFaltas(statisticsEquipo) {
  if (!statisticsEquipo) return null;
  const entrada = statisticsEquipo.find(s => s.type === "Fouls");
  return entrada && entrada.value !== null ? Number(entrada.value) : null;
}

// A partir de partidos completos (ya con .statistics adentro), arma la serie de
// faltas propias/del rival de un equipo puntual.
function construirSerieFaltas(partidosCompletos, teamId) {
  const serie = [];
  partidosCompletos.forEach(item => {
    if (!item.statistics || item.statistics.length < 2) return;
    const esLocal = String(item.teams.home.id) === String(teamId);
    const statsPropias = item.statistics.find(s => String(s.team.id) === String(teamId));
    const statsRival = item.statistics.find(s => String(s.team.id) !== String(teamId));
    const propias = valorFaltas(statsPropias ? statsPropias.statistics : null);
    const rival = valorFaltas(statsRival ? statsRival.statistics : null);
    if (propias === null || rival === null) return;
    serie.push({ fecha: item.fixture.date, propias, rival, esLocal });
  });
  return serie;
}

// Total de faltas (ambos equipos sumados) de cada enfrentamiento H2H.
function construirSerieFaltasTotal(partidosCompletos) {
  const serie = [];
  partidosCompletos.forEach(item => {
    if (!item.statistics || item.statistics.length < 2) return;
    const vals = item.statistics.map(s => valorFaltas(s.statistics)).filter(v => v !== null);
    if (vals.length < 2) return;
    serie.push({ fecha: item.fixture.date, total: vals[0] + vals[1] });
  });
  return serie;
}

// Tasas de un equipo separadas por localía: si juega de local hoy, usamos su tasa
// histórica DE LOCAL (no la general); si juega de visitante, la de visitante. Con
// shrinkage hacia la tasa general del equipo cuando la muestra de esa condición
// puntual es chica (evita que 2-3 partidos de local determinen todo el ajuste).
function calcularTasasConLocalia(serie, kickoff, lambda, condicion) {
  if (!serie.length) return { n: 0, cometidas: null, recibidas: null, nCondicion: 0, nombreCondicion: condicion, usoShrinkage: false, nEfectivo: 0 };

  const pesosGeneral = stats.pesosDecaimiento(serie.map(x => x.fecha), kickoff, lambda);
  const cometidasGeneral = stats.mediaPonderada(serie.map(x => x.propias), pesosGeneral);
  const recibidasGeneral = stats.mediaPonderada(serie.map(x => x.rival), pesosGeneral);

  const filtro = condicion === "local" ? x => x.esLocal : x => !x.esLocal;
  const serieCond = serie.filter(filtro);

  if (!serieCond.length) {
    return { n: serie.length, cometidas: cometidasGeneral, recibidas: recibidasGeneral, nCondicion: 0, nombreCondicion: condicion, usoShrinkage: false, nEfectivo: 0 };
  }

  const pesosCond = stats.pesosDecaimiento(serieCond.map(x => x.fecha), kickoff, lambda);
  const nEfectivoCond = stats.muestraEfectiva(pesosCond);
  const cometidasCond = stats.mediaPonderada(serieCond.map(x => x.propias), pesosCond);
  const recibidasCond = stats.mediaPonderada(serieCond.map(x => x.rival), pesosCond);

  const cometidas = stats.shrinkage(cometidasCond, cometidasGeneral, nEfectivoCond, K_SHRINKAGE_LOCALIA);
  const recibidas = stats.shrinkage(recibidasCond, recibidasGeneral, nEfectivoCond, K_SHRINKAGE_LOCALIA);

  return {
    n: serie.length, cometidas, recibidas, nCondicion: serieCond.length,
    nombreCondicion: condicion, usoShrinkage: nEfectivoCond < K_SHRINKAGE_LOCALIA * 2,
    nEfectivo: nEfectivoCond
  };
}

// ---------- Datos informativos (racha/clima) — siguen siendo pedidos en vivo, no
// tiene sentido guardarlos históricamente ----------

async function fetchStandingsGrupos(leagueId, headers) {
  if (!leagueId) return [];
  const respLigas = await fetch(`${BASE_URL}/leagues?id=${encodeURIComponent(leagueId)}`, { headers });
  const dataLigas = await respLigas.json();
  const liga = (dataLigas.response || [])[0];
  const temporadas = liga ? (liga.seasons || []) : [];
  const hoy = new Date().toISOString().slice(0, 10);
  const porFecha = temporadas.find(s => s.start && s.end && s.start <= hoy && hoy <= s.end);
  const porFlag = temporadas.find(s => s.current);
  const masReciente = temporadas.slice().sort((a, b) => b.year - a.year)[0];
  const elegida = porFecha || porFlag || masReciente;
  if (!elegida) return [];
  const respStand = await fetch(`${BASE_URL}/standings?league=${encodeURIComponent(leagueId)}&season=${elegida.year}`, { headers });
  const dataStand = await respStand.json();
  const tabla = (dataStand.response || [])[0];
  return tabla ? (tabla.league.standings || []) : [];
}

function extraerForma(grupos, teamId) {
  for (const g of grupos) {
    const eq = g.find(e => String(e.team.id) === String(teamId));
    if (eq) return eq.form || null;
  }
  return null;
}

async function fetchClima(city, kickoff) {
  if (!city || !kickoff) return null;
  const geoResp = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1`);
  const geoData = await geoResp.json();
  const loc = (geoData.results || [])[0];
  if (!loc) return null;

  const fechaInicio = kickoff.slice(0, 10);
  const fechaFinObj = new Date(fechaInicio + "T00:00:00Z");
  fechaFinObj.setUTCDate(fechaFinObj.getUTCDate() + 1);
  const fechaFin = fechaFinObj.toISOString().slice(0, 10);
  const climaResp = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}&hourly=temperature_2m,precipitation,wind_speed_10m&start_date=${fechaInicio}&end_date=${fechaFin}&timezone=UTC`);
  const climaData = await climaResp.json();
  const horas = climaData.hourly ? climaData.hourly.time : [];
  if (!horas.length) return null;

  const kickoffTime = new Date(kickoff).getTime();
  let mejorIdx = 0, mejorDist = Infinity;
  horas.forEach((h, i) => {
    const dist = Math.abs(new Date(h + "Z").getTime() - kickoffTime);
    if (dist < mejorDist) { mejorDist = dist; mejorIdx = i; }
  });

  return {
    city, temperature_c: climaData.hourly.temperature_2m[mejorIdx],
    precipitation_mm: climaData.hourly.precipitation[mejorIdx],
    wind_speed_kmh: climaData.hourly.wind_speed_10m[mejorIdx]
  };
}

module.exports = { calcularPrediccion, valorFaltas, esDerbi };
