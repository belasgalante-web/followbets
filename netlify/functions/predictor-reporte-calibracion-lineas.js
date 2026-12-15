// Calibración unificada de los 6 mercados numéricos — v2: usa TODAS las líneas guardadas
// por partido (no solo la justa), porque la línea justa está definida como el punto de
// máxima incertidumbre (Over/Under más parejo posible), así que medir calibración SOLO
// ahí concentraba casi todo en el mismo rango de probabilidad — no daba variedad real
// para comparar. Cada línea guardada (0.5, 1.5, 2.5, etc.) aporta un dato de calibración
// independiente, con su propio rango de probabilidad y su propio acierto/fallo contra el
// mismo resultado real del partido — igual que las 3 probabilidades de Resultado.
//
// Mismo mecanismo de tandas resumibles que los reportes anteriores.

const { getStore, connectLambda } = require("@netlify/blobs");
const { MERCADOS_VALIDOS, ejecutarConLimite } = require("./lib/log-historico-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

const TAMANO_TANDA = 800;
const CONCURRENCIA_MAXIMA = 8;
const CLAVE_PROGRESO = "calibracion-lineas-todas-v2-progreso";
const MERCADOS_NUMERICOS = MERCADOS_VALIDOS.filter(m => m !== "resultado");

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

function nuevoAcumulador() {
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
    progreso = {
      indiceMercado: 0, claves: null, indiceProximo: 0,
      partidosProcesados: 0, lineasAportadas: 0, sinLineas: 0, sinResultado: 0,
      acumuladoPorMercado: {}, terminado: false, iniciado: new Date().toISOString()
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
        progreso.indiceMercado++;
        progreso.claves = null;
        continue;
      }

      await ejecutarConLimite(tanda, CONCURRENCIA_MAXIMA, async (clave) => {
        const registro = await storeLog.get(clave, { type: "json" }).catch(() => null);
        progreso.partidosProcesados++;
        if (!registro || registro.resultadoReal === null || registro.resultadoReal === undefined || !registro.prediccion) {
          progreso.sinResultado++;
          return;
        }
        const lineas = registro.prediccion.lines;
        if (!Array.isArray(lineas) || !lineas.length) { progreso.sinLineas++; return; }

        const real = typeof registro.resultadoReal === "object" ? registro.resultadoReal.total : registro.resultadoReal;
        if (real === undefined || real === null) { progreso.sinResultado++; return; }

        if (!progreso.acumuladoPorMercado[market]) progreso.acumuladoPorMercado[market] = nuevoAcumulador();

        // Cada línea guardada aporta su propio dato de calibración — no solo la justa.
        for (const l of lineas) {
          const favorito = l.over >= l.under ? "over" : "under";
          const probFavorito = l[favorito];
          const acerto = favorito === "over" ? real > l.linea : real < l.linea;
          const bucket = claveBucket(probFavorito);
          progreso.acumuladoPorMercado[market][bucket].total++;
          if (acerto) progreso.acumuladoPorMercado[market][bucket].aciertos++;
          progreso.lineasAportadas++;
        }
      });

      progreso.indiceProximo += tanda.length;
      if (progreso.indiceProximo >= progreso.claves.length) {
        progreso.indiceMercado++;
        progreso.claves = null;
      }

      await storeReportes.setJSON(CLAVE_PROGRESO, progreso);
    }

    if (progreso.indiceMercado >= MERCADOS_NUMERICOS.length) progreso.terminado = true;
    await storeReportes.setJSON(CLAVE_PROGRESO, progreso);

    if (!progreso.terminado) {
      return responder(200, {
        terminado: false,
        mercadoActual: MERCADOS_NUMERICOS[progreso.indiceMercado],
        partidosProcesados: progreso.partidosProcesados,
        lineasAportadas: progreso.lineasAportadas,
        msUsados: Date.now() - inicio,
        siguientePaso: "Volvé a llamar a este mismo link para seguir."
      });
    }
    return responder(200, armarReporteFinal(progreso));
  } catch (err) {
    return responder(502, { error: "Falló el reporte de calibración unificada.", detalle: err.message, stack: err.stack });
  }
}

function armarReporteFinal(progreso) {
  const reporte = {};
  for (const [market, buckets] of Object.entries(progreso.acumuladoPorMercado)) {
    reporte[market] = BUCKETS.map(b => {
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
    partidosProcesados: progreso.partidosProcesados,
    lineasAportadas: progreso.lineasAportadas,
    sinLineas: progreso.sinLineas,
    sinResultado: progreso.sinResultado,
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
