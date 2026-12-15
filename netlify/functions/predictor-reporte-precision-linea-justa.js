// Reporte de precisión de los 6 mercados numéricos (Goles, Corners, Tarjetas, Faltas,
// Remates, Tiros al Arco) — para cada partido cerrado, mide cuánto se desvió el
// resultado real de la línea justa que dimos (siempre termina en .5, así que la
// desviación cae siempre exacto en uno de 10 valores posibles, sin ambigüedad).
// Agrupa por mercado y por liga.
//
// Mismo mecanismo de tandas resumibles que los reportes de Resultado — procesa un
// mercado por vez (dentro del mismo job), avanzando por índice propio en tandas de 800.

const { getStore, connectLambda } = require("@netlify/blobs");
const { MERCADOS_VALIDOS, ejecutarConLimite } = require("./lib/log-historico-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

const TAMANO_TANDA = 800;
const CONCURRENCIA_MAXIMA = 8;
const CLAVE_PROGRESO = "precision-linea-justa-progreso";
const MERCADOS_NUMERICOS = MERCADOS_VALIDOS.filter(m => m !== "resultado");

function claveBucket(desviacion) {
  const d = Math.round(desviacion * 10) / 10; // evita basura de punto flotante
  if (d <= -4.5) return "-4.5 o menos";
  if (d >= 4.5) return "+4.5 o más";
  return d > 0 ? `+${d}` : `${d}`;
}

const ORDEN_BUCKETS = ["-4.5 o menos", "-3.5", "-2.5", "-1.5", "-0.5", "+0.5", "+1.5", "+2.5", "+3.5", "+4.5 o más"];

function nuevoAcumuladorLiga() {
  const porBucket = {};
  ORDEN_BUCKETS.forEach(b => { porBucket[b] = 0; });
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
    progreso = {
      indiceMercado: 0, claves: null, indiceProximo: 0,
      procesados: 0, sinResultado: 0,
      acumuladoPorMercadoLiga: {}, terminado: false, iniciado: new Date().toISOString()
    };
  }
  if (progreso.terminado && p.reiniciar !== "1") {
    return responder(200, armarReporteFinal(progreso));
  }

  try {
    while (progreso.indiceMercado < MERCADOS_NUMERICOS.length && Date.now() - inicio < 15000) {
      const market = MERCADOS_NUMERICOS[progreso.indiceMercado];

      if (!progreso.claves) {
        const pagina = await storeLog.list({ prefix: `log:${market}:` });
        progreso.claves = pagina.blobs.map(b => b.key);
        progreso.indiceProximo = 0;
      }

      const tanda = progreso.claves.slice(progreso.indiceProximo, progreso.indiceProximo + TAMANO_TANDA);
      if (!tanda.length) {
        // Este mercado ya se terminó — pasamos al siguiente.
        progreso.indiceMercado++;
        progreso.claves = null;
        continue;
      }

      await ejecutarConLimite(tanda, CONCURRENCIA_MAXIMA, async (clave) => {
        const registro = await storeLog.get(clave, { type: "json" }).catch(() => null);
        progreso.procesados++;
        if (!registro || registro.resultadoReal === null || registro.resultadoReal === undefined || !registro.prediccion || registro.prediccion.fair_line === undefined) {
          progreso.sinResultado++;
          return;
        }
        const real = typeof registro.resultadoReal === "object" ? registro.resultadoReal.total : registro.resultadoReal;
        if (real === undefined || real === null) { progreso.sinResultado++; return; }

        const desviacion = real - registro.prediccion.fair_line;
        const bucket = claveBucket(desviacion);

        const ligaId = registro.leagueId;
        if (!progreso.acumuladoPorMercadoLiga[market]) progreso.acumuladoPorMercadoLiga[market] = {};
        if (!progreso.acumuladoPorMercadoLiga[market][ligaId]) progreso.acumuladoPorMercadoLiga[market][ligaId] = nuevoAcumuladorLiga();
        progreso.acumuladoPorMercadoLiga[market][ligaId][bucket]++;
      });

      progreso.indiceProximo += tanda.length;
      if (progreso.indiceProximo >= progreso.claves.length) {
        progreso.indiceMercado++;
        progreso.claves = null;
      }

      // Guardamos progreso después de cada tanda, no solo al final del while — si el
      // presupuesto de tiempo corta a mitad de un mercado, no se pierde nada.
      await storeReportes.setJSON(CLAVE_PROGRESO, progreso);
    }

    if (progreso.indiceMercado >= MERCADOS_NUMERICOS.length) progreso.terminado = true;
    await storeReportes.setJSON(CLAVE_PROGRESO, progreso);

    if (!progreso.terminado) {
      return responder(200, {
        terminado: false,
        mercadoActual: MERCADOS_NUMERICOS[progreso.indiceMercado],
        procesados: progreso.procesados,
        msUsados: Date.now() - inicio,
        siguientePaso: "Volvé a llamar a este mismo link para seguir."
      });
    }
    return responder(200, armarReporteFinal(progreso));
  } catch (err) {
    return responder(502, { error: "Falló el reporte de precisión.", detalle: err.message, stack: err.stack });
  }
}

function armarReporteFinal(progreso) {
  const reporte = {};
  for (const [market, porLiga] of Object.entries(progreso.acumuladoPorMercadoLiga)) {
    reporte[market] = {};
    for (const [ligaId, buckets] of Object.entries(porLiga)) {
      const totalLiga = ORDEN_BUCKETS.reduce((a, b) => a + buckets[b], 0);
      reporte[market][ligaId] = ORDEN_BUCKETS.map(b => ({
        desviacion: b,
        cantidad: buckets[b],
        porcentaje: totalLiga ? Number((buckets[b] / totalLiga * 100).toFixed(1)) : 0
      }));
    }
  }
  return {
    terminado: true,
    totalProcesados: progreso.procesados,
    sinResultadoOIncompletos: progreso.sinResultado,
    porMercado: reporte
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
