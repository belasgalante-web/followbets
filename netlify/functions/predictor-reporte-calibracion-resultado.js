// Reporte de calibración del mercado Resultado — para cada partido ya cerrado, mira la
// probabilidad que le dimos a la opción MÁS probable (Local/Empate/Visitante, la más
// alta de las 3) y si esa opción efectivamente pasó. Agrupa por liga y por rango de
// probabilidad, mostrando cantidad de predicciones, aciertos y % de acierto.
//
// Es un reporte, no una pantalla — se consulta cuando hace falta. .list() devuelve TODAS
// las claves de una sola vez (confirmado con datos reales: 7395 claves, 1 sola página) —
// pero procesarlas todas de una excede el tiempo disponible, así que se guarda la lista
// completa de claves UNA vez y se avanza por índice propio, en tandas de tamaño fijo,
// en vez de confiar en el cursor de .list() para saber "cuánto falta" (ese cursor no
// sirve para esto, ya que list() no pagina acá).

const { getStore, connectLambda } = require("@netlify/blobs");
const { ejecutarConLimite } = require("./lib/log-historico-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

const TAMANO_TANDA = 800; // subido desde 400 con un dato real: 400 tardó solo 2.9s de los 8s disponibles
const CONCURRENCIA_MAXIMA = 8;
const CLAVE_PROGRESO = "calibracion-resultado-progreso";

const BUCKETS = [
  { etiqueta: "33.33% - 40.99%", min: 33.33, max: 41 },
  { etiqueta: "41.00% - 49.99%", min: 41, max: 50 },
  { etiqueta: "50.00% - 59.99%", min: 50, max: 60 },
  { etiqueta: "60.00% - 69.99%", min: 60, max: 70 },
  { etiqueta: "70.00% - 79.99%", min: 70, max: 80 },
  { etiqueta: "80.00% - 100%", min: 80, max: 100.01 }
];

function claveBucket(prob) {
  for (const b of BUCKETS) if (prob >= b.min && prob < b.max) return b.etiqueta;
  return BUCKETS[BUCKETS.length - 1].etiqueta;
}

function nuevoAcumuladorLiga() {
  const porBucket = {};
  BUCKETS.forEach(b => { porBucket[b.etiqueta] = { total: 0, aciertos: 0 }; });
  return porBucket;
}

async function handlerInterno(event) {
  connectLambda(event);
  const inicio = Date.now();
  const p = event.queryStringParameters || {};
  const storeLog = getStore("log-predicciones");
  const storeReportes = getStore("reportes");

  let progreso = await storeReportes.get(CLAVE_PROGRESO, { type: "json" }).catch(() => null);
  if (!progreso || p.reiniciar === "1") {
    // .list() devuelve todo de una (confirmado: 1 sola página con miles de claves) — se
    // guarda la lista completa acá, una única vez, y de ahí en más se avanza por índice.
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
      const probFavorito = probs[favorito];
      const acerto = favorito === registro.resultadoReal.resultado;

      const ligaId = registro.leagueId;
      if (!progreso.acumuladoPorLiga[ligaId]) progreso.acumuladoPorLiga[ligaId] = nuevoAcumuladorLiga();
      const bucket = claveBucket(probFavorito);
      progreso.acumuladoPorLiga[ligaId][bucket].total++;
      if (acerto) progreso.acumuladoPorLiga[ligaId][bucket].aciertos++;
    });

    progreso.indiceProximo += tanda.length;
    if (progreso.indiceProximo >= progreso.todasLasClaves.length) progreso.terminado = true;

    // La lista completa de claves no hace falta guardarla de nuevo en cada vuelta si ya
    // terminamos — pero mientras seguimos, sí, para poder retomar.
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
    return responder(502, { error: "Falló el reporte de calibración.", detalle: err.message, stack: err.stack });
  }
}

function armarReporteFinal(progreso) {
  const porLiga = {};
  for (const [ligaId, buckets] of Object.entries(progreso.acumuladoPorLiga)) {
    porLiga[ligaId] = BUCKETS.map(b => {
      const d = buckets[b.etiqueta];
      return {
        rango: b.etiqueta,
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
