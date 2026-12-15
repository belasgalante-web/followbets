// Traduce una probabilidad puntual (la del lado favorito de una predicción) en el %
// de acierto histórico real, leyendo el snapshot que arma predictor-calibracion-
// snapshot.js una vez por semana. Reemplaza el label "Alta/Media/Baja" (una fórmula
// propia basada en tamaño de muestra) por un número real: "cuando decimos esto,
// históricamente acertamos X% de las veces".

const { getStore } = require("@netlify/blobs");

const CLAVE_SNAPSHOT_FINAL = "calibracion-snapshot-actual";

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

// Umbral mínimo de muestra para confiar en el % del snapshot — con muy pocos casos en
// ese rango puntual, el número puede ser ruido, no una calibración real.
const MUESTRA_MINIMA_CONFIABLE = 30;

async function obtenerHistoricoConfianza(market, probFavorito) {
  try {
    const storeReportes = getStore("reportes");
    const snapshot = await storeReportes.get(CLAVE_SNAPSHOT_FINAL, { type: "json" });
    if (!snapshot || !snapshot.porMercado || !snapshot.porMercado[market]) return null;

    const rango = claveBucket(probFavorito);
    const datoRango = snapshot.porMercado[market][rango];
    if (!datoRango || datoRango.pct === null) return null;

    return {
      rango,
      porcentajeHistorico: datoRango.pct,
      muestra: datoRango.n,
      muestraChica: datoRango.n < MUESTRA_MINIMA_CONFIABLE,
      snapshotActualizado: snapshot.actualizado
    };
  } catch (e) {
    return null; // si falla la lectura, seguimos sin este dato — nunca debe tumbar la predicción
  }
}

async function obtenerHistoricoParaLineaJusta(market, lineaJusta, lineas) {
  if (!Array.isArray(lineas)) return null;
  const entrada = lineas.find(l => l.linea === lineaJusta);
  if (!entrada) return null;
  const favorito = entrada.over >= entrada.under ? "over" : "under";
  return obtenerHistoricoConfianza(market, entrada[favorito]);
}

module.exports = { obtenerHistoricoConfianza, obtenerHistoricoParaLineaJusta, claveBucket, BUCKETS, CLAVE_SNAPSHOT_FINAL };
