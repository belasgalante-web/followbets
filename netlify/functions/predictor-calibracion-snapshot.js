// Snapshot de calibración — corre una vez por semana (programada), recalcula la misma
// tabla de calibración que ya validamos hoy (Resultado por favorito de las 3
// probabilidades; los 6 mercados numéricos por TODAS las líneas guardadas, no solo la
// justa) y guarda un snapshot liviano y final. El Predictor en vivo lee ese snapshot
// (una lectura barata) para mostrar el % histórico real en vez del label "Alta/Media/
// Baja" — nunca recalcula esto en el momento, sería demasiado lento.
//
// Mismo mecanismo de tandas resumibles que los reportes de hoy — "Run now" desde el
// panel de Netlify para probarlo a mano (la URL directa no dispara funciones
// programadas, ya lo confirmamos antes).

const { getStore, connectLambda } = require("@netlify/blobs");
const { MERCADOS_VALIDOS, ejecutarConLimite } = require("./lib/log-historico-comun");
const { conCharsetUTF8 } = require("./lib/arbitros-comun");

const TAMANO_TANDA = 800;
const CONCURRENCIA_MAXIMA = 8;
const CLAVE_PROGRESO = "calibracion-snapshot-progreso";
const CLAVE_SNAPSHOT_FINAL = "calibracion-snapshot-actual";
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

  // Todos los mercados en un único recorrido — "resultado" primero, después los 6
  // numéricos, cada uno con su propia lógica de cálculo pero el mismo mecanismo de avance.
  const TODOS_LOS_MERCADOS = ["resultado", ...MERCADOS_NUMERICOS];

  let progreso = await storeReportes.get(CLAVE_PROGRESO, { type: "json" }).catch(() => null);
  if (!progreso || p.reiniciar === "1") {
    progreso = {
      indiceMercado: 0, claves: null, indiceProximo: 0,
      procesados: 0, sinDatos: 0,
      acumuladoPorMercado: {}, terminado: false, iniciado: new Date().toISOString()
    };
  }
  if (progreso.terminado && p.reiniciar !== "1") {
    return responder(200, { yaEstaba: true, snapshot: await storeReportes.get(CLAVE_SNAPSHOT_FINAL, { type: "json" }).catch(() => null) });
  }

  try {
    while (progreso.indiceMercado < TODOS_LOS_MERCADOS.length && Date.now() - inicio < 20000) {
      const market = TODOS_LOS_MERCADOS[progreso.indiceMercado];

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
        progreso.procesados++;
        if (!registro || registro.resultadoReal === null || registro.resultadoReal === undefined || !registro.prediccion) {
          progreso.sinDatos++;
          return;
        }
        if (!progreso.acumuladoPorMercado[market]) progreso.acumuladoPorMercado[market] = nuevoAcumulador();

        if (market === "resultado") {
          const probs = registro.prediccion.probabilities;
          if (!probs) { progreso.sinDatos++; return; }
          const favorito = probs.local >= probs.empate && probs.local >= probs.visitante ? "local"
            : (probs.visitante >= probs.empate ? "visitante" : "empate");
          const probFavorito = probs[favorito];
          const acerto = favorito === registro.resultadoReal.resultado;
          const bucket = claveBucket(probFavorito);
          progreso.acumuladoPorMercado[market][bucket].total++;
          if (acerto) progreso.acumuladoPorMercado[market][bucket].aciertos++;
        } else {
          const lineas = registro.prediccion.lines;
          if (!Array.isArray(lineas) || !lineas.length) { progreso.sinDatos++; return; }
          const real = typeof registro.resultadoReal === "object" ? registro.resultadoReal.total : registro.resultadoReal;
          if (real === undefined || real === null) { progreso.sinDatos++; return; }
          for (const l of lineas) {
            const favorito = l.over >= l.under ? "over" : "under";
            const probFavorito = l[favorito];
            const acerto = favorito === "over" ? real > l.linea : real < l.linea;
            const bucket = claveBucket(probFavorito);
            progreso.acumuladoPorMercado[market][bucket].total++;
            if (acerto) progreso.acumuladoPorMercado[market][bucket].aciertos++;
          }
        }
      });

      progreso.indiceProximo += tanda.length;
      if (progreso.indiceProximo >= progreso.claves.length) {
        progreso.indiceMercado++;
        progreso.claves = null;
      }

      await storeReportes.setJSON(CLAVE_PROGRESO, progreso);
    }

    if (progreso.indiceMercado >= TODOS_LOS_MERCADOS.length) {
      progreso.terminado = true;
      // Snapshot final — liviano, solo % y n por mercado/rango, para que el Predictor
      // en vivo lo lea barato. Se guarda aparte del progreso (que sí tiene los conteos
      // crudos, útil para diagnóstico, pero no hace falta que la app lo lea).
      const snapshotFinal = { actualizado: new Date().toISOString(), porMercado: {} };
      for (const [market, buckets] of Object.entries(progreso.acumuladoPorMercado)) {
        snapshotFinal.porMercado[market] = {};
        for (const b of BUCKETS) {
          const d = buckets[b.etiqueta];
          snapshotFinal.porMercado[market][b.etiqueta] = {
            n: d.total,
            pct: d.total ? Number((d.aciertos / d.total * 100).toFixed(1)) : null
          };
        }
      }
      await storeReportes.setJSON(CLAVE_SNAPSHOT_FINAL, snapshotFinal);
    }
    await storeReportes.setJSON(CLAVE_PROGRESO, progreso);

    if (!progreso.terminado) {
      return responder(200, {
        terminado: false,
        mercadoActual: TODOS_LOS_MERCADOS[progreso.indiceMercado],
        procesados: progreso.procesados,
        msUsados: Date.now() - inicio,
        siguientePaso: "Volvé a llamar (o Run now) para seguir."
      });
    }
    return responder(200, { terminado: true, snapshotGuardado: true });
  } catch (err) {
    return responder(502, { error: "Falló el snapshot de calibración.", detalle: err.message, stack: err.stack });
  }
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
