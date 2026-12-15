// Reporte de calibración del mercado Resultado, pero agrupado por TIPO de favorito
// (Local/Empate/Visitante) en vez de por rango de probabilidad — para cada liga,
// cuántas veces dijimos "Local es favorito" y cuántas veces Local efectivamente ganó,
// y lo mismo para Empate y Visitante.
//
// Mismo mecanismo de tandas resumibles que el reporte por rango (ver
// predictor-reporte-calibracion-resultado.js) — .list() devuelve todas las claves de
// una sola vez, así que se guarda la lista completa una vez y se avanza por índice
// propio, en tandas de 800 (tamaño ya confirmado con datos reales del otro reporte).

const { getStore, connectLambda } = require("@netlify/blobs");
const { ejecutarConLimite } = require("./lib/log-historico-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

const TAMANO_TANDA = 800;
const CONCURRENCIA_MAXIMA = 8;
const CLAVE_PROGRESO = "calibracion-resultado-por-tipo-progreso";

function nuevoAcumuladorLiga() {
  return {
    local: { total: 0, aciertos: 0 },
    empate: { total: 0, aciertos: 0 },
    visitante: { total: 0, aciertos: 0 }
  };
}

async function handlerInterno(event) {
  connectLambda(event);
  const inicio = Date.now();
  const p = event.queryStringParameters || {};
  const storeLog = getStore("log-predicciones");
  const storeReportes = getStore("reportes");

  let progreso = await storeReportes.get(CLAVE_PROGRESO, { type: "json" }).catch(() => null);
  if (!progreso || p.reiniciar === "1") {
    const pagina = await storeLog.list({ prefix: "log:resultado:" });
    const todasLasClaves = pagina.blobs.map(b => b.key);
    progreso = { todasLasClaves, indiceProximo: 0, procesados: 0, sinResultado: 0, acumuladoPorLiga: {}, terminado: false, iniciado: new Date().toISOString() };
  }
  if (progreso.terminado && p.reiniciar !== "1") {
    return responder(200, armarReporteFinal(progreso));
  }

  try {
    const tanda = progreso.todasLasClaves.slice(progreso.indiceProximo, progreso.indiceProximo + TAMANO_TANDA);

    await ejecutarConLimite(tanda, CONCURRENCIA_MAXIMA, async (clave) => {
      const registro = await storeLog.get(clave, { type: "json" }).catch(() => null);
      progreso.procesados++;
      if (!registro || !registro.resultadoReal || !registro.prediccion || !registro.prediccion.probabilities) {
        progreso.sinResultado++;
        return;
      }
      const probs = registro.prediccion.probabilities;
      const favorito = probs.local >= probs.empate && probs.local >= probs.visitante ? "local"
        : (probs.visitante >= probs.empate ? "visitante" : "empate");
      const acerto = favorito === registro.resultadoReal.resultado;

      const ligaId = registro.leagueId;
      if (!progreso.acumuladoPorLiga[ligaId]) progreso.acumuladoPorLiga[ligaId] = nuevoAcumuladorLiga();
      progreso.acumuladoPorLiga[ligaId][favorito].total++;
      if (acerto) progreso.acumuladoPorLiga[ligaId][favorito].aciertos++;
    });

    progreso.indiceProximo += tanda.length;
    if (progreso.indiceProximo >= progreso.todasLasClaves.length) progreso.terminado = true;

    await storeReportes.setJSON(CLAVE_PROGRESO, progreso);

    if (!progreso.terminado) {
      return responder(200, {
        terminado: false,
        procesados: progreso.procesados,
        totalClaves: progreso.todasLasClaves.length,
        msUsados: Date.now() - inicio,
        siguientePaso: "Volvé a llamar a este mismo link para seguir."
      });
    }
    return responder(200, armarReporteFinal(progreso));
  } catch (err) {
    return responder(502, { error: "Falló el reporte de calibración por tipo.", detalle: err.message, stack: err.stack });
  }
}

function armarReporteFinal(progreso) {
  const porLiga = {};
  for (const [ligaId, tipos] of Object.entries(progreso.acumuladoPorLiga)) {
    porLiga[ligaId] = ["local", "empate", "visitante"].map(tipo => {
      const d = tipos[tipo];
      return {
        favorito: tipo,
        predicciones: d.total,
        aciertos: d.aciertos,
        porcentajeAcierto: d.total ? Number((d.aciertos / d.total * 100).toFixed(1)) : null
      };
    });
  }
  return {
    terminado: true,
    totalProcesados: progreso.procesados,
    totalClaves: progreso.todasLasClaves.length,
    sinResultadoOIncompletos: progreso.sinResultado,
    porLiga
  };
}

function responder(statusCode, bodyObj) {
  return conCharsetUTF8({ statusCode, body: JSON.stringify(bodyObj, null, 2) });
}

exports.handler = async function (event) {
  try {
    return await handlerInterno(event);
  } catch (err) {
    return conCharsetUTF8({ statusCode: 200, body: JSON.stringify({ error: "error_inesperado", detalle: err.message, stack: err.stack }) });
  }
};
