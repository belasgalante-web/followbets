// Motor del Predictor de Líneas para NFL — v1. Alcance fijado por el usuario: SOLO dos
// mercados, Ganador (moneyline) y Puntos Totales (suma de puntos de ambos equipos) — no
// los 6 mercados que ya tiene H2H/Líneas para NFL.
//
// Fuente de datos: store "nfl-historico" — partidos completos agregados (marcador final,
// estadísticas de equipo/jugador por partido), NO datos de jugada a jugada (play-by-play).
// Por eso el diseño NO sigue al pie de la letra el documento de referencia que el usuario
// compartió (que asume una arquitectura basada en PBP) — se usa como inspiración, según
// aclaró el propio usuario ("Sé que es otro enfoque, pero quizá sirva como inspiración"),
// y en su lugar se apoya en metodologías públicas y citables que sí funcionan con
// resultados agregados por partido.
//
// Motor 1 — Ganador: sistema Elo de FiveThirtyEight para NFL (repo público
// "fivethirtyeight/nfl-elo-game", forecast.py) — rating inicial 1505, K=20, ventaja de
// localía +65 puntos de Elo, multiplicador de margen de victoria (goleadas mueven más el
// rating que un triunfo ajustado), regresión de 1/3 hacia la media entre temporadas
// (un equipo no arranca la temporada siguiente exactamente donde terminó la anterior).
// Contraste secundario (informativo, no mezclado en la probabilidad final todavía):
// expectativa Pitagórica con exponente 2.37 — valor establecido en la literatura de
// fútbol americano (Football Outsiders / Pro-Football-Reference).
//
// Motor 2 — Puntos Totales: mismo patrón ataque/defensa multiplicativo que el proyecto ya
// usa para Goles en fútbol, aplicado a puntos anotados/recibidos por partido en vez de
// goles. Binomial Negativa en vez de Poisson cuando hay sobredispersión real (mismo
// criterio que el resto del proyecto: varianza > media*1.05) — el anotado de la NFL es
// conocido por tener más varianza que la que explicaría un Poisson puro.
//
// Disciplina "look-ahead-safe" en todo el archivo: toda función que procesa una secuencia
// de partidos solo mira los partidos ANTERIORES al que se está evaluando en cada paso —
// imprescindible tanto para que el backtest no haga trampa como para el día de mañana,
// cuando esto sirva una predicción real de un partido que todavía no se jugó.

const ELO_INICIAL = 1505;
const ELO_K = 20;
const ELO_VENTAJA_LOCAL = 65;
const ELO_REGRESION_ENTRE_TEMPORADAS = 1 / 3; // hacia ELO_INICIAL, ver procesarEloYPuntosSecuencial
const PITAGORICA_EXPONENTE = 2.37;

const K_SHRINKAGE_PUNTOS = 4; // muestra de NFL es chica (16-20 partidos/temporada) comparada con fútbol — shrinkage más agresivo
const PROMEDIO_LIGA_INICIAL = 22.5; // prior de arranque (puntos por equipo por partido); se reemplaza rápido por el promedio real observado

function eloEsperado(ratingA, ratingB) {
  return 1 / (1 + Math.pow(10, -(ratingA - ratingB) / 400));
}

// FiveThirtyEight, forecast.py: multiplicador de margen de victoria — un triunfo por
// mucho margen mueve el rating más que uno ajustado, pero el efecto se atenúa cuando la
// diferencia de Elo ya predecía ese resultado (ganarle "como se esperaba" a un rival mucho
// más débil no debería mover tanto el rating como una sorpresa).
function multiplicadorMOV(margen, difEloAbs) {
  const m = Math.max(1, Math.abs(margen));
  return Math.log(m + 1) * (2.2 / (0.001 * difEloAbs + 2.2));
}

function shrinkage(estimacionPropia, referencia, n, k) {
  const w = n / (n + k);
  return w * estimacionPropia + (1 - w) * referencia;
}

function pitagorica(favor, contra) {
  const fx = Math.pow(Math.max(favor, 0.1), PITAGORICA_EXPONENTE);
  const cx = Math.pow(Math.max(contra, 0.1), PITAGORICA_EXPONENTE);
  return fx / (fx + cx);
}

// Estado mutable del motor — ratings de Elo, series de puntos a favor/en contra por
// equipo, y el promedio de liga observado hasta el momento. Se construye vacío (para
// arrancar un backtest desde el principio de la historia) o se llena procesando partidos
// pasados (para llegar al "hoy" y predecir un partido que todavía no se jugó).
function crearEstado() {
  return { ratings: new Map(), puntosFavor: new Map(), temporadaActual: null, sumaPuntosLiga: 0, nTeamGamesLiga: 0 };
}

function getRating(estado, id) {
  return estado.ratings.has(String(id)) ? estado.ratings.get(String(id)) : ELO_INICIAL;
}
function getSerie(estado, id) {
  const key = String(id);
  if (!estado.puntosFavor.has(key)) estado.puntosFavor.set(key, []);
  return estado.puntosFavor.get(key);
}
function promedioLigaActual(estado) {
  return estado.nTeamGamesLiga >= 20 ? (estado.sumaPuntosLiga / estado.nTeamGamesLiga) : PROMEDIO_LIGA_INICIAL;
}

// Calcula la predicción de un partido (homeId vs awayId) a partir del estado ACTUAL —
// sin modificarlo. Es la misma fórmula tanto adentro del backtest (evaluando un partido
// pasado con el estado de ese momento) como para una predicción real de un partido futuro
// (con el estado construido con toda la historia disponible hasta hoy).
function predecirPartido(estado, homeId, awayId) {
  const rHome = getRating(estado, homeId), rAway = getRating(estado, awayId);
  const difElo = (rHome + ELO_VENTAJA_LOCAL) - rAway;
  const probHome = eloEsperado(rHome + ELO_VENTAJA_LOCAL, rAway);

  const serieHome = getSerie(estado, homeId), serieAway = getSerie(estado, awayId);
  const promLiga = promedioLigaActual(estado);

  const tasas = serie => {
    if (!serie.length) return { propios: promLiga, recibidos: promLiga, n: 0 };
    const n = serie.length;
    const propiosProm = serie.reduce((a, x) => a + x.favor, 0) / n;
    const recibidosProm = serie.reduce((a, x) => a + x.contra, 0) / n;
    return {
      propios: shrinkage(propiosProm, promLiga, n, K_SHRINKAGE_PUNTOS),
      recibidos: shrinkage(recibidosProm, promLiga, n, K_SHRINKAGE_PUNTOS),
      n
    };
  };
  const tHome = tasas(serieHome), tAway = tasas(serieAway);
  // Mismo esquema de referencia que Goles en fútbol: dividir por el promedio general de
  // las 4 tasas en juego para no duplicar el nivel general de anotación al multiplicar.
  const referencia = (tHome.propios + tAway.propios + tHome.recibidos + tAway.recibidos) / 4 || promLiga;
  const expHome = referencia ? tHome.propios * (tAway.recibidos / referencia) : promLiga;
  const expAway = referencia ? tAway.propios * (tHome.recibidos / referencia) : promLiga;
  const totalEsperado = expHome + expAway;

  // Pitagórica: contraste secundario del Ganador, informativo — no se mezcla con Elo en
  // la probabilidad final todavía.
  const pitHome = pitagorica(tHome.propios, tHome.recibidos);
  const pitAway = pitagorica(tAway.propios, tAway.recibidos);

  return {
    elo_home: Number(rHome.toFixed(1)), elo_away: Number(rAway.toFixed(1)), dif_elo: Number(difElo.toFixed(1)),
    prob_home_elo: probHome, prob_home_pitagorica: pitHome / (pitHome + pitAway),
    total_esperado: totalEsperado, exp_home: expHome, exp_away: expAway,
    n_partidos_home: tHome.n, n_partidos_away: tAway.n
  };
}

// Aplica el resultado REAL de un partido al estado (Elo + series de puntos) — se llama
// DESPUÉS de predecirPartido, nunca antes, para no filtrar el resultado a su propia
// predicción. `partido` espera { season, fecha, homeId, awayId, puntosHome, puntosAway }.
function actualizarEstado(estado, partido, prediccion) {
  // Regresión entre temporadas — se aplica UNA vez, a TODOS los equipos a la vez, al
  // detectar que empezó una temporada nueva (no partido a partido dentro de la misma
  // temporada, y no equipo por equipo en su primer partido — el "reseteo" de pretemporada
  // le pasa a la liga entera al mismo tiempo).
  if (estado.temporadaActual !== null && partido.season !== estado.temporadaActual) {
    for (const [id, r] of estado.ratings.entries()) {
      estado.ratings.set(id, ELO_INICIAL * ELO_REGRESION_ENTRE_TEMPORADAS + r * (1 - ELO_REGRESION_ENTRE_TEMPORADAS));
    }
  }
  estado.temporadaActual = partido.season;

  const rHome = getRating(estado, partido.homeId), rAway = getRating(estado, partido.awayId);
  const margen = partido.puntosHome - partido.puntosAway;
  const realHome = margen > 0 ? 1 : (margen < 0 ? 0 : 0.5);
  const mult = multiplicadorMOV(margen, Math.abs(prediccion.dif_elo));
  estado.ratings.set(String(partido.homeId), rHome + ELO_K * mult * (realHome - prediccion.prob_home_elo));
  estado.ratings.set(String(partido.awayId), rAway + ELO_K * mult * ((1 - realHome) - (1 - prediccion.prob_home_elo)));

  getSerie(estado, partido.homeId).push({ fecha: partido.fecha, favor: partido.puntosHome, contra: partido.puntosAway });
  getSerie(estado, partido.awayId).push({ fecha: partido.fecha, favor: partido.puntosAway, contra: partido.puntosHome });

  estado.sumaPuntosLiga += (partido.puntosHome + partido.puntosAway);
  estado.nTeamGamesLiga += 2; // dos "equipo-partido" por partido, para que el promedio de liga sea puntos por equipo por partido
}

// Procesa TODOS los partidos (de una o varias temporadas) YA ORDENADOS cronológicamente
// (más viejo primero) y devuelve, para cada uno, el estado justo ANTES de procesarlo (lo
// que una predicción real habría visto) junto con el resultado real — para poder evaluar
// sin haber hecho trampa. Cada elemento de `partidosOrdenados` espera:
// { gameId, season, fecha, homeId, awayId, puntosHome, puntosAway }.
function procesarEloYPuntosSecuencial(partidosOrdenados) {
  const estado = crearEstado();
  const resultados = [];

  partidosOrdenados.forEach(p => {
    if (p.puntosHome === null || p.puntosHome === undefined || p.puntosAway === null || p.puntosAway === undefined) return;

    // Ver actualizarEstado: la regresión entre temporadas necesita saber la temporada
    // ANTES de calcular la predicción de este partido (si arranca una temporada nueva,
    // hay que regresar los ratings antes de usarlos) — por eso se hace en dos pasos acá
    // en vez de un solo llamado a predecir+actualizar.
    if (estado.temporadaActual !== null && p.season !== estado.temporadaActual) {
      for (const [id, r] of estado.ratings.entries()) {
        estado.ratings.set(id, ELO_INICIAL * ELO_REGRESION_ENTRE_TEMPORADAS + r * (1 - ELO_REGRESION_ENTRE_TEMPORADAS));
      }
    }
    estado.temporadaActual = p.season;

    const pred = predecirPartido(estado, p.homeId, p.awayId);

    resultados.push({
      gameId: p.gameId, season: p.season, fecha: p.fecha, homeId: p.homeId, awayId: p.awayId,
      // Estado ANTES del partido:
      elo_home_antes: pred.elo_home, elo_away_antes: pred.elo_away,
      prob_home_elo: pred.prob_home_elo, prob_home_pitagorica: pred.prob_home_pitagorica,
      total_esperado: pred.total_esperado, exp_home: pred.exp_home, exp_away: pred.exp_away,
      n_partidos_home: pred.n_partidos_home, n_partidos_away: pred.n_partidos_away,
      // Resultado real, conocido recién ahora, para evaluar:
      puntos_home_real: p.puntosHome, puntos_away_real: p.puntosAway,
      total_real: p.puntosHome + p.puntosAway,
      home_gano: p.puntosHome > p.puntosAway
    });

    // actualizarEstado también revisa el cambio de temporada — inofensivo repetirlo, ya
    // quedó aplicado arriba y estado.temporadaActual ya coincide, así que no vuelve a disparar.
    actualizarEstado(estado, p, pred);
  });

  return resultados;
}

// Construye el estado final (Elo + series de puntos) procesando TODA la historia
// disponible — usado para predecir un partido real que todavía no se jugó (a diferencia
// de procesarEloYPuntosSecuencial, que evalúa cada partido contra el estado de SU momento).
function construirEstadoDesdeHistorial(partidosOrdenados) {
  const estado = crearEstado();
  partidosOrdenados.forEach(p => {
    if (p.puntosHome === null || p.puntosHome === undefined || p.puntosAway === null || p.puntosAway === undefined) return;
    if (estado.temporadaActual !== null && p.season !== estado.temporadaActual) {
      for (const [id, r] of estado.ratings.entries()) {
        estado.ratings.set(id, ELO_INICIAL * ELO_REGRESION_ENTRE_TEMPORADAS + r * (1 - ELO_REGRESION_ENTRE_TEMPORADAS));
      }
    }
    estado.temporadaActual = p.season;
    const pred = predecirPartido(estado, p.homeId, p.awayId);
    actualizarEstado(estado, p, pred);
  });
  return estado;
}

// ---------- Binomial Negativa / Poisson EXACTOS (sin simulación) ----------
// Se usan para evaluar el backtest rápido (miles de partidos) y, más adelante, para dar
// percentiles/probabilidades por línea en una predicción real sin pagar el costo de una
// simulación Monte Carlo. log-gamma hace falta porque el coeficiente de la NB no es un
// factorial entero cuando r (estimado de datos reales) no es entero.
const LANCZOS_G = 7;
const LANCZOS_COEF = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028,
  771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7
];
function logGamma(x) {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  x -= 1;
  let a = LANCZOS_COEF[0];
  const t = x + LANCZOS_G + 0.5;
  for (let i = 1; i < LANCZOS_G + 2; i++) a += LANCZOS_COEF[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
function nbPMF(k, media, r) {
  if (!(r > 0) || !isFinite(r)) return poissonPMFExacta(k, media);
  const p = r / (r + media);
  const logP = logGamma(k + r) - logGamma(r) - logGamma(k + 1) + r * Math.log(p) + k * Math.log(1 - p);
  return Math.exp(logP);
}
function poissonPMFExacta(k, lambda) {
  if (lambda <= 0) return k === 0 ? 1 : 0;
  return Math.exp(-lambda + k * Math.log(lambda) - logGamma(k + 1));
}
function percentilDesdePMF(pmfFn, p, maxK) {
  let acc = 0;
  for (let i = 0; i <= maxK; i++) { acc += pmfFn(i); if (acc >= p) return i; }
  return maxK;
}
// Ajusta (media, varianza) observadas -> {tipo, r|null} — mismo umbral que el resto del
// proyecto (predictor-stats.ajustarDistribucion): solo se usa NB si varianza > media*1.05.
function ajustarDispersion(media, varianza) {
  if (media === null || varianza === null || !(varianza > media * 1.05)) return { tipo: "poisson", media, r: null };
  const r = (media * media) / (varianza - media);
  return { tipo: "binomial_negativa", media, r };
}

// Igual criterio que predictor-stats.calcularLineasYProbabilidades (la línea justa es la
// .5 más cercana a 50/50 Over/Under, y se muestran 5 líneas alrededor), pero calculado con
// la PMF exacta de la distribución (NB o Poisson) en vez de muestrear — no hace falta
// simular para un solo partido, y es más preciso.
function calcularLineasDesdePMF(media, dispersion, maxK) {
  maxK = maxK || Math.ceil(media * 3) + 30;
  const pmfFn = k => dispersion.tipo === "binomial_negativa" ? nbPMF(k, media, dispersion.r) : poissonPMFExacta(k, media);
  const sobrevivenciaSobreLinea = linea => {
    // P(X > linea) = 1 - P(X <= floor(linea)) -- linea siempre termina en .5 acá.
    let acumHasta = 0;
    for (let i = 0; i <= Math.floor(linea); i++) acumHasta += pmfFn(i);
    return Math.max(0, Math.min(1, 1 - acumHasta));
  };
  const candidatas = [];
  for (let base = Math.floor(media) - 4; base <= Math.floor(media) + 4; base++) candidatas.push(base + 0.5);
  let lineaJusta = candidatas[0], mejorDist = 1;
  candidatas.forEach(linea => {
    const over = sobrevivenciaSobreLinea(linea);
    const dist = Math.abs(over - 0.5);
    if (dist < mejorDist) { mejorDist = dist; lineaJusta = linea; }
  });
  let inicio = lineaJusta - 2;
  if (inicio < 0.5) inicio = 0.5;
  const cincoLineas = [inicio, inicio + 1, inicio + 2, inicio + 3, inicio + 4];
  const lineas = cincoLineas.map(linea => {
    const over = sobrevivenciaSobreLinea(linea);
    return { linea, over: Number((over * 100).toFixed(1)), under: Number(((1 - over) * 100).toFixed(1)) };
  });
  return { lineaJusta, lineas };
}

module.exports = {
  ELO_INICIAL, ELO_K, ELO_VENTAJA_LOCAL, ELO_REGRESION_ENTRE_TEMPORADAS, PITAGORICA_EXPONENTE,
  eloEsperado, multiplicadorMOV, shrinkage, pitagorica,
  crearEstado, predecirPartido, actualizarEstado,
  procesarEloYPuntosSecuencial, construirEstadoDesdeHistorial,
  logGamma, nbPMF, poissonPMFExacta, percentilDesdePMF, ajustarDispersion, calcularLineasDesdePMF
};
