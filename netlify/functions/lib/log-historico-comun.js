// Motor genérico del log histórico de predicciones — un solo lugar que sirve a los 7
// mercados (Goles, Resultado, Corners, Tarjetas, Faltas, Remates, Tiros al Arco), en vez
// de copiar el patrón iniciar/avanzar/estado 7 veces. Cubre dos casos de uso:
//
// 1) BACKFILL histórico: recrea la predicción que el modelo actual habría hecho para un
//    partido YA TERMINADO, usando su fecha real como referencia (respeta qué datos
//    existían en ese momento — mismo mecanismo ya probado en los backtests grandes de
//    Goles/Resultado), y la guarda junto al resultado real (que ya se conoce).
//
// 2) ALTA DIARIA hacia adelante: un día antes de cada partido programado, calcula y
//    congela la predicción — sin depender de que nadie abra la app. El resultado real
//    se completa después, aparte, cuando el partido efectivamente termina (lo hace el
//    mismo escaneo diario que ya detecta partidos finalizados).
//
// En los dos casos, la predicción queda "congelada": una vez guardada para un
// partido+mercado, no se vuelve a tocar.

const { claveFixture, claveIndiceLiga } = require("./partidos-comun");
const stats = require("./predictor-stats");

const faltasCore = require("./predictor-faltas-core");
const rematesCore = require("./predictor-remates-core");
const tarjetasCore = require("./predictor-tarjetas-core");
const golesCore = require("./predictor-goles-core");
const tirosArcoCore = require("./predictor-tiros-arco-core");
const cornersCore = require("./predictor-corners-core");
const resultadoCore = require("./predictor-resultado-core");

// Mismo criterio que realDesdeEstadistica en predictor-backtest.js — un valor por
// equipo, sumados. Se repite acá (en vez de importar) para que esta librería no dependa
// de un archivo pensado para peticiones HTTP síncronas.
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

// Config de los 7 mercados — calcularPrediccion(args) hace el cálculo real (mismo core
// que usa la app en vivo); obtenerReal(partidoCompleto, homeId, awayId) saca el
// resultado real de un partido ya terminado. Todos reciben los mismos 3 argumentos
// aunque algunos los ignoren (goles/resultado no necesitan homeId/awayId para esto).
const CONFIG_MERCADOS = {
  goles: {
    calcularPrediccion: (args) => golesCore.calcularPrediccion(args),
    obtenerReal: (partidoCompleto) => {
      if (!partidoCompleto.goals || partidoCompleto.goals.home === null || partidoCompleto.goals.away === null) return null;
      return { home: partidoCompleto.goals.home, away: partidoCompleto.goals.away, total: partidoCompleto.goals.home + partidoCompleto.goals.away };
    },
    modelVersion: stats.MODEL_VERSION_GOLES
  },
  resultado: {
    calcularPrediccion: (args) => resultadoCore.calcularPrediccion(args),
    obtenerReal: (partidoCompleto) => {
      if (!partidoCompleto.goals || partidoCompleto.goals.home === null || partidoCompleto.goals.away === null) return null;
      const resultado = partidoCompleto.goals.home > partidoCompleto.goals.away ? "local"
        : (partidoCompleto.goals.home === partidoCompleto.goals.away ? "empate" : "visitante");
      return { home: partidoCompleto.goals.home, away: partidoCompleto.goals.away, resultado };
    },
    modelVersion: stats.MODEL_VERSION_RESULTADO
  },
  faltas: {
    calcularPrediccion: (args) => faltasCore.calcularPrediccion({ ...args, city: null, omitirInformativo: true }),
    obtenerReal: realDesdeEstadistica(faltasCore.valorFaltas),
    modelVersion: stats.MODEL_VERSION
  },
  remates: {
    calcularPrediccion: (args) => rematesCore.calcularPrediccion(args),
    obtenerReal: realDesdeEstadistica(rematesCore.valorRemates),
    modelVersion: stats.MODEL_VERSION_REMATES
  },
  tarjetas: {
    calcularPrediccion: (args) => tarjetasCore.calcularPrediccion(args),
    obtenerReal: (partidoCompleto) => {
      const puntos = tarjetasCore.calcularPuntosTarjetasPorEquipo(partidoCompleto);
      if (puntos.home === null || puntos.away === null) return null;
      return puntos.home + puntos.away;
    },
    modelVersion: stats.MODEL_VERSION_TARJETAS
  },
  tiros_arco: {
    calcularPrediccion: (args) => tirosArcoCore.calcularPrediccion(args),
    obtenerReal: realDesdeEstadistica(tirosArcoCore.valorEstadistica),
    modelVersion: stats.MODEL_VERSION_TIROS_ARCO
  },
  corners: {
    calcularPrediccion: (args) => cornersCore.calcularPrediccion(args),
    obtenerReal: realDesdeEstadistica(cornersCore.valorEstadistica),
    modelVersion: stats.MODEL_VERSION_CORNERS
  }
};

// Corre una lista de tareas async con un límite de cuántas van en simultáneo — evita
// saturar la API o los pedidos a Netlify Blobs cuando se procesa una tanda grande (cada
// partido dispara varios pedidos internos: historial, H2H, árbitro).
async function ejecutarConLimite(items, limite, fn) {
  const resultados = new Array(items.length);
  let indice = 0;
  async function trabajador() {
    while (indice < items.length) {
      const miIndice = indice++;
      resultados[miIndice] = await fn(items[miIndice], miIndice);
    }
  }
  const trabajadores = Array.from({ length: Math.min(limite, items.length) }, trabajador);
  await Promise.all(trabajadores);
  return resultados;
}

const MERCADOS_VALIDOS = Object.keys(CONFIG_MERCADOS);

// Clave de cada registro del log — un fixture puede tener hasta 7 (uno por mercado).
function claveLog(market, fixtureId) {
  return `log:${market}:${fixtureId}`;
}

// Todos los partidos FINALIZADOS de una liga, sin recortar a un N — para el backfill
// histórico queremos todo lo que haya en la base (2024-2026), no una muestra.
async function obtenerTodosLosFinalizados(storePartidos, leagueId) {
  const indice = await storePartidos.get(claveIndiceLiga(leagueId), { type: "json" }).catch(() => null) || [];
  const partidos = await Promise.all(indice.map(e => storePartidos.get(claveFixture(e.fixtureId), { type: "json" }).catch(() => null)));
  return partidos.filter(p => p && p.fixture && p.fixture.status && ["FT", "AET", "PEN"].includes(p.fixture.status.short));
}

// Calcula y guarda (si no existe ya) la predicción de un mercado para un partido YA
// TERMINADO, junto con el resultado real — usado por el backfill histórico. No pide
// nada a la API en vivo salvo lo que el propio core necesite (árbitro, etc. ya vienen
// resueltos con datos propios en la mayoría de los casos).
async function backfillUnPartido(storeLog, market, partidoCompleto, leagueId, headers) {
  const cfg = CONFIG_MERCADOS[market];
  const fixtureId = partidoCompleto.fixture.id;
  const clave = claveLog(market, fixtureId);

  const yaExiste = await storeLog.get(clave, { type: "json" }).catch(() => null);
  if (yaExiste) return { tipo: "ya_existia" };

  const homeId = partidoCompleto.teams.home.id, awayId = partidoCompleto.teams.away.id;
  const real = cfg.obtenerReal(partidoCompleto, homeId, awayId);
  if (real === null || real === undefined) return { tipo: "sin_resultado_real" };

  let prediccion;
  try {
    prediccion = await cfg.calcularPrediccion({
      fixtureId, homeId, awayId, kickoff: partidoCompleto.fixture.date,
      referee: partidoCompleto.fixture.referee, leagueId, headers
    });
  } catch (e) {
    return { tipo: "error", error: e.message, stack: e.stack };
  }
  if (!prediccion || prediccion.error) return { tipo: "insuficiente" };

  const registro = {
    fixtureId, market, leagueId, kickoff: partidoCompleto.fixture.date,
    homeId, awayId, homeName: partidoCompleto.teams.home.name, awayName: partidoCompleto.teams.away.name,
    modelVersion: cfg.modelVersion, origen: "backfill",
    calculadoEn: new Date().toISOString(),
    prediccion, resultadoReal: real, cerradoEn: new Date().toISOString()
  };
  await storeLog.setJSON(clave, registro);
  return { tipo: "guardado" };
}

module.exports = { CONFIG_MERCADOS, MERCADOS_VALIDOS, claveLog, obtenerTodosLosFinalizados, backfillUnPartido, ejecutarConLimite };
