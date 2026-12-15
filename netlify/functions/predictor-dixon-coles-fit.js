// Estima el parámetro rho de Dixon-Coles CON NUESTROS PROPIOS DATOS — no lo importa de
// ningún paper. Usa una búsqueda de grilla (probar muchos valores de rho y quedarse con
// el que mejor explica los resultados reales) sobre partidos ya finalizados de una liga.
//
// A diferencia de una predicción real, ACÁ no reutilizamos calcularExpectativasYMatriz
// completo — hace demasiadas lecturas por partido (historial de 40 + H2H de hasta 20)
// y con decenas de partidos a la vez eso agotaba la memoria de la función y la hacía
// caer. En su lugar, calculamos un lambda/mu más simple y liviano (ventana más chica,
// sin H2H, sin xG) — no necesitamos precisión de nivel "predicción individual" para
// esto, necesitamos una estimación razonable de UN solo número (rho) usando muchos
// partidos. Look-ahead-safe igual que siempre: solo partidos anteriores al kickoff.

const { getStore, connectLambda } = require("@netlify/blobs");
const { tauDixonColes } = require("./lib/predictor-goles-core");
const { claveFixture, claveIndiceEquipo, claveIndiceLiga, LIGAS_OBJETIVO } = require("./lib/partidos-comun");
const stats = require("./lib/predictor-stats");

const VENTANA_LIGERA = 15;
const K_SHRINKAGE_LIGERO = 6;
const LAMBDA_DECAY = 0.02;

const RHOS_A_PROBAR = []; // se completa abajo: de -0.50 a 0.20 en pasos de 0.01
for (let r = -50; r <= 20; r++) RHOS_A_PROBAR.push(r / 100);

function poissonPMFPunto(k, lambda) {
  if (k < 0) return 0;
  let factorial = 1;
  for (let i = 2; i <= k; i++) factorial *= i;
  return (Math.pow(lambda, k) * Math.exp(-lambda)) / factorial;
}

// Log-verosimilitud de UN partido real (golesHome, golesAway) bajo Dixon-Coles con este rho.
function logVerosimilitudPartido(golesHome, golesAway, lambda, mu, rho) {
  const pBase = poissonPMFPunto(golesHome, lambda) * poissonPMFPunto(golesAway, mu);
  // La corrección de Dixon-Coles SOLO existe para estos 4 resultados puntuales — para
  // cualquier otro marcador real (2-0, 3-1, etc.) tau es 1 siempre, no hay nada que tocar.
  const esCasoBajo = golesHome <= 1 && golesAway <= 1;
  const tau = esCasoBajo ? tauDixonColes(golesHome, golesAway, lambda, mu, rho) : 1;
  const p = Math.max(1e-10, pBase * tau);
  return Math.log(p);
}

// Promedio de goles a favor de un equipo, en una ventana chica de sus últimos partidos
// ANTES de kickoffTime — sin separar local/visitante (simplificación deliberada, para
// mantener el costo bajo), sin H2H, sin xG.
async function promedioGolesLigero(store, teamId, kickoffTime) {
  const indice = await store.get(claveIndiceEquipo(teamId), { type: "json" }).catch(() => null) || [];
  const pasados = indice.filter(e => new Date(e.fecha).getTime() < kickoffTime).slice(0, VENTANA_LIGERA);
  if (!pasados.length) return { propios: null, recibidos: null, n: 0 };

  const partidos = await Promise.all(pasados.map(e => store.get(claveFixture(e.fixtureId), { type: "json" }).catch(() => null)));
  const serie = [];
  partidos.forEach(item => {
    if (!item || !item.goals || item.goals.home === null) return;
    const esLocal = String(item.teams.home.id) === String(teamId);
    serie.push({
      fecha: item.fixture.date,
      propios: esLocal ? item.goals.home : item.goals.away,
      recibidos: esLocal ? item.goals.away : item.goals.home
    });
  });
  if (!serie.length) return { propios: null, recibidos: null, n: 0 };

  const pesos = stats.pesosDecaimiento(serie.map(x => x.fecha), new Date(kickoffTime).toISOString(), LAMBDA_DECAY);
  return {
    propios: stats.mediaPonderada(serie.map(x => x.propios), pesos),
    recibidos: stats.mediaPonderada(serie.map(x => x.recibidos), pesos),
    n: serie.length
  };
}

async function calcularLambdaMuLigero(store, homeId, awayId, kickoffTime) {
  const [fHome, fAway] = await Promise.all([
    promedioGolesLigero(store, homeId, kickoffTime),
    promedioGolesLigero(store, awayId, kickoffTime)
  ]);
  if (!fHome.n || !fAway.n) return null;
  const referencia = (fHome.propios + fAway.propios + fHome.recibidos + fAway.recibidos) / 4;
  if (!referencia) return null;
  return {
    lambda: fHome.propios * (fAway.recibidos / referencia),
    mu: fAway.propios * (fHome.recibidos / referencia)
  };
}

async function handlerInterno(event) {
  connectLambda(event);
  const p = event.queryStringParameters || {};
  const leagueId = p.leagueId;
  if (!leagueId || !LIGAS_OBJETIVO.includes(Number(leagueId))) {
    return { statusCode: 400, body: JSON.stringify({ error: "Falta leagueId, o no es una de las 4 ligas soportadas." }) };
  }
  const n = Math.min(150, Math.max(20, parseInt(p.n, 10) || 80));

  const storePartidos = getStore("partidos-completos");
  const indice = await storePartidos.get(claveIndiceLiga(leagueId), { type: "json" }).catch(() => null) || [];
  const candidatosIds = indice.slice(0, Math.min(indice.length, n * 2)).map(e => e.fixtureId);
  const partidos = (await Promise.all(candidatosIds.map(id => storePartidos.get(claveFixture(id), { type: "json" }).catch(() => null))))
    .filter(p => p && p.fixture && p.fixture.status && ["FT", "AET", "PEN"].includes(p.fixture.status.short) && p.goals && p.goals.home !== null)
    .slice(0, n);

  if (partidos.length < 20) {
    return { statusCode: 200, body: JSON.stringify({ error: "muestra_insuficiente", n_disponibles: partidos.length, mensaje: "Hacen falta al menos 20 partidos con resultado para estimar algo con sentido." }) };
  }

  // En tandas de a 15, versión liviana (ventana de 15 partidos por equipo, sin H2H) —
  // mucho menos peso en memoria que la función completa de predicción.
  const TAMANO_TANDA = 15;
  const puntos = [];
  for (let i = 0; i < partidos.length; i += TAMANO_TANDA) {
    const tanda = partidos.slice(i, i + TAMANO_TANDA);
    const resultadosTanda = await Promise.all(tanda.map(async partido => {
      const homeId = partido.teams.home.id, awayId = partido.teams.away.id;
      const kickoffTime = new Date(partido.fixture.date).getTime();
      try {
        const lm = await calcularLambdaMuLigero(storePartidos, homeId, awayId, kickoffTime);
        if (!lm) return null;
        return { golesHome: partido.goals.home, golesAway: partido.goals.away, lambda: lm.lambda, mu: lm.mu };
      } catch (e) { return null; }
    }));
    puntos.push(...resultadosTanda.filter(Boolean));
  }

  if (puntos.length < 20) {
    return { statusCode: 200, body: JSON.stringify({ error: "muestra_insuficiente_tras_calculo", n_disponibles: puntos.length }) };
  }

  let mejorRho = 0, mejorLogVerosimilitud = -Infinity;
  const curva = [];
  for (const rho of RHOS_A_PROBAR) {
    let suma = 0;
    for (const punto of puntos) suma += logVerosimilitudPartido(punto.golesHome, punto.golesAway, punto.lambda, punto.mu, rho);
    curva.push({ rho: Number(rho.toFixed(2)), log_verosimilitud: Number(suma.toFixed(2)) });
    if (suma > mejorLogVerosimilitud) { mejorLogVerosimilitud = suma; mejorRho = rho; }
  }

  return {
    statusCode: 200,
    body: JSON.stringify({
      leagueId, n_partidos_usados: puntos.length,
      nota_metodologica: "Versión liviana: ventana de 15 partidos por equipo, sin H2H, sin xG — suficiente para estimar un solo parámetro agregado (rho), no busca la precisión de una predicción individual.",
      rho_estimado: mejorRho,
      rho_en_el_borde_de_la_grilla: mejorRho === RHOS_A_PROBAR[0] || mejorRho === RHOS_A_PROBAR[RHOS_A_PROBAR.length - 1],
      log_verosimilitud_en_rho_estimado: Number(mejorLogVerosimilitud.toFixed(2)),
      log_verosimilitud_en_rho_cero: curva.find(c => c.rho === 0).log_verosimilitud,
      mejora_vs_sin_correccion: Number((mejorLogVerosimilitud - curva.find(c => c.rho === 0).log_verosimilitud).toFixed(2)),
      curva_completa: curva,
      instrucciones: "Copiá 'rho_estimado' y 'n_partidos_usados' a mano en RHO_POR_LIGA (predictor-goles-core.js), formato: \"" + leagueId + "\": { rho: " + mejorRho + ", nMuestra: " + puntos.length + " }. El valor no se aplica tal cual — pasa por shrinkage hacia 0 según nMuestra antes de usarse en cada predicción, así que aunque la mejora de hoy sea chica, guardarlo no hace daño: el propio mecanismo lo va a dejar pesar poco hasta que haya más evidencia detrás. Si 'rho_en_el_borde_de_la_grilla' da true, esperá a tener más muestra antes de guardar nada."
    }, null, 2)
  };
}

exports.handler = async function (event) {
  const { conCharsetUTF8 } = require("./lib/arbitros-comun");
  return conCharsetUTF8(await handlerInterno(event));
};
