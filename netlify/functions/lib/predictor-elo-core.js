// Elo — señal de "fuerza estructural" de cada equipo, independiente del ataque/defensa
// basado en goles que ya usamos en Goles/Resultado. Se calcula aparte y se COMBINA con
// el modelo existente (ensamble, no un factor más adentro de la misma cadena) — porque
// el rating de un equipo depende de TODA la red de resultados de la liga (contra quién
// jugó, y qué rating tenía ESE rival en ESE momento), no solo del historial de los dos
// equipos de hoy. Por eso necesita procesar la liga completa en orden cronológico
// estricto, no puede calcularse mirando solo a los dos equipos del partido puntual.
//
// Puntos de partida NO medidos todavía con datos propios (misma honestidad que con
// rho de Dixon-Coles): la ventaja de localía en puntos Elo, el factor K, y la escala de
// conversión de diferencia de Elo a diferencia de goles esperada son valores de la
// literatura general de sistemas Elo de fútbol — quedan como primer candidato a medir
// con backtest propio si el ensamble muestra que vale la pena.

const { claveIndiceLiga } = require("./partidos-comun");

const ELO_INICIAL = 1500;
const ELO_K_BASE = 20;
const ELO_VENTAJA_LOCAL = 60; // puntos de Elo que se le suman al local al calcular el resultado esperado
const ELO_A_GOLES = 400; // "cada 400 puntos de diferencia de Elo, ~1 gol esperado de diferencia" — orden de magnitud de la literatura, no calibrado con datos propios

function expectedScore(ratingA, ratingB) {
  return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
}

function actualScore(golesA, golesB) {
  if (golesA > golesB) return 1;
  if (golesA < golesB) return 0;
  return 0.5;
}

// Multiplicador por diferencia de gol — mismo patrón que el sistema "World Football Elo
// Ratings" (goleadas mueven el rating más que un triunfo apretado).
function multiplicadorMargen(difGoles) {
  const dif = Math.abs(difGoles);
  if (dif <= 1) return 1;
  if (dif === 2) return 1.5;
  return (11 + dif) / 8;
}

// Procesa una lista de partidos YA ORDENADA cronológicamente (más viejo primero) y
// devuelve el rating final de cada equipo tras procesarlos todos.
// Los IDs de equipo llegan con tipos inconsistentes según de dónde vengan: como texto
// desde una URL de predicción en vivo, como número desde nuestra propia base de datos.
// Un Map de JS distingue "435" de 435 — sin normalizar, la búsqueda nunca encuentra el
// rating real y cae siempre al valor inicial. Normalizamos a texto en los dos lados
// (acá y en calcularEloParaPartido), mismo criterio defensivo que ya usa el resto del
// proyecto (ej. obtenerH2H) para este mismo problema.
function calcularRatings(partidosOrdenados) {
  const ratings = new Map();
  const getRating = id => (ratings.has(String(id)) ? ratings.get(String(id)) : ELO_INICIAL);

  partidosOrdenados.forEach(p => {
    if (p.golesHome === null || p.golesHome === undefined || p.golesAway === null || p.golesAway === undefined) return;
    const rHome = getRating(p.homeId), rAway = getRating(p.awayId);
    const esperadoHome = expectedScore(rHome + ELO_VENTAJA_LOCAL, rAway);
    const realHome = actualScore(p.golesHome, p.golesAway);
    const mult = multiplicadorMargen(p.golesHome - p.golesAway);
    ratings.set(String(p.homeId), rHome + ELO_K_BASE * mult * (realHome - esperadoHome));
    ratings.set(String(p.awayId), rAway + ELO_K_BASE * mult * ((1 - realHome) - (1 - esperadoHome)));
  });

  return ratings;
}

// Trae el índice de liga (ya tiene fecha/goles/equipos, no hace falta traer cada
// partido completo) y calcula los ratings de Elo de TODOS los equipos, usando solo
// partidos anteriores a kickoffTime — look-ahead-safe, igual que el resto del proyecto.
async function calcularEloParaPartido(storePartidos, leagueId, homeId, awayId, kickoffTime) {
  const indice = await storePartidos.get(claveIndiceLiga(leagueId), { type: "json" }).catch(() => null) || [];
  const partidosAntes = indice
    .filter(e => new Date(e.fecha).getTime() < kickoffTime && e.homeId !== undefined && e.awayId !== undefined)
    .sort((a, b) => new Date(a.fecha) - new Date(b.fecha)); // cronológico estricto, no el orden del índice (que es al revés)

  if (partidosAntes.length < 30) return null; // muy poca muestra de liga, no calculamos nada todavía

  const ratings = calcularRatings(partidosAntes);
  const ratingHome = ratings.has(String(homeId)) ? ratings.get(String(homeId)) : ELO_INICIAL;
  const ratingAway = ratings.has(String(awayId)) ? ratings.get(String(awayId)) : ELO_INICIAL;

  const diferenciaElo = (ratingHome + ELO_VENTAJA_LOCAL) - ratingAway;
  const margenGolesImplicado = diferenciaElo / ELO_A_GOLES;

  return {
    rating_home: Number(ratingHome.toFixed(1)), rating_away: Number(ratingAway.toFixed(1)),
    diferencia_elo: Number(diferenciaElo.toFixed(1)), margen_goles_implicado: Number(margenGolesImplicado.toFixed(3)),
    n_partidos_liga_usados: partidosAntes.length
  };
}

module.exports = { calcularRatings, calcularEloParaPartido, expectedScore, ELO_INICIAL, ELO_VENTAJA_LOCAL, ELO_A_GOLES };
