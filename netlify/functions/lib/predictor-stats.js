// Motor estadístico del Predictor de Líneas — funciones puras, sin I/O.
// Separado del handler a propósito: esto es lo que se testea/audita/versiona
// independientemente de cómo se consiguen los datos.

const MODEL_VERSION = "faltas-v4";
const MODEL_VERSION_REMATES = "remates-v1";
const MODEL_VERSION_TARJETAS = "tarjetas-v1";
const MODEL_VERSION_GOLES = "goles-v1";
const MODEL_VERSION_TIROS_ARCO = "tiros-arco-v1";
const MODEL_VERSION_CORNERS = "corners-v1";
const MODEL_VERSION_RESULTADO = "resultado-v1";

// ---------- Ponderación temporal (exponential decay) ----------
// peso_t = exp(-lambda * antigüedad_en_dias), normalizado para que sumen 1 al usarse.
// lambda configurable: un lambda más alto le da más peso relativo a lo reciente.
function pesosDecaimiento(fechas, fechaReferencia, lambda) {
  const refTime = new Date(fechaReferencia).getTime();
  return fechas.map(f => {
    const dias = Math.max(0, (refTime - new Date(f).getTime()) / 86400000);
    return Math.exp(-lambda * dias);
  });
}

function mediaPonderada(valores, pesos) {
  const sumaPesos = pesos.reduce((a, b) => a + b, 0);
  if (!sumaPesos || !valores.length) return null;
  const suma = valores.reduce((a, v, i) => a + v * pesos[i], 0);
  return suma / sumaPesos;
}

function varianzaPonderada(valores, pesos, media) {
  const sumaPesos = pesos.reduce((a, b) => a + b, 0);
  if (!sumaPesos || media === null) return null;
  const suma = valores.reduce((a, v, i) => a + pesos[i] * Math.pow(v - media, 2), 0);
  return suma / sumaPesos;
}

// "Tamaño de muestra efectivo" de un set de pesos exponenciales — se usa para shrinkage
// y para el cálculo de confianza (no es lo mismo tener 30 partidos con pesos parejos
// que 30 partidos donde 25 no pesan casi nada por ser viejos).
function muestraEfectiva(pesos) {
  const suma = pesos.reduce((a, b) => a + b, 0);
  const sumaCuadrados = pesos.reduce((a, b) => a + b * b, 0);
  return sumaCuadrados ? (suma * suma) / sumaCuadrados : 0;
}

// Combina la muestra efectiva de local y visitante para el puntaje de confianza — NO
// como una suma simple. Con una suma, un equipo con muchísima muestra (ej. 40 partidos)
// puede "tapar" a un rival con casi nada (ej. 3 partidos) en el total combinado, dando
// una confianza "Alta" aunque la predicción dependa fuertemente del lado con poquísimos
// datos. La media armónica, en cambio, queda dominada por el valor más chico de los
// dos — si un lado tiene muy poca muestra, el combinado baja fuerte sin importar cuánta
// muestra tenga el otro.
function muestraEfectivaCombinada(a, b) {
  if (a <= 0 || b <= 0) return 0;
  return (2 * a * b) / (a + b);
}

// ---------- Shrinkage genérico ----------
// estimacion_ajustada = n/(n+k) * estimacion_propia + k/(n+k) * referencia
function shrinkage(estimacionPropia, referencia, n, k) {
  const w = n / (n + k);
  return w * estimacionPropia + (1 - w) * referencia;
}

// ---------- Generador de números aleatorios con semilla fija ----------
// Sin esto, cada simulación da un resultado ligeramente distinto aunque los datos de
// entrada sean idénticos — rompe la reproducibilidad. Con la misma semilla, la misma
// secuencia de números siempre sale igual.
function crearGeneradorSemilla(semilla) {
  let a = semilla >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Convierte un texto (ej. "fixtureId:modelVersion:expectativa") en un entero de 32 bits
// usable como semilla — así la misma combinación de partido+features siempre simula igual.
function semillaDesdeTexto(texto) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < texto.length; i++) {
    hash ^= texto.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

// ---------- Muestreo aleatorio ----------
function muestraNormalEstandar(rng) {
  rng = rng || Math.random;
  let u1 = 0;
  while (u1 === 0) u1 = rng();
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

// Gamma(shape, scale) — Marsaglia-Tsang, con boost para shape<1.
function muestraGamma(shape, scale, rng) {
  rng = rng || Math.random;
  if (shape < 1) {
    const u = rng();
    return muestraGamma(shape + 1, scale, rng) * Math.pow(u, 1 / shape);
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x, v;
    do {
      x = muestraNormalEstandar(rng);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rng();
    if (u < 1 - 0.0331 * x * x * x * x) return d * v * scale;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v * scale;
  }
}

// Poisson(lambda) — suma de exponenciales (Knuth). O(lambda), suficiente para los
// rangos de faltas/tarjetas de un partido (no miles de eventos).
function muestraPoisson(lambda, rng) {
  rng = rng || Math.random;
  if (lambda <= 0) return 0;
  const L = Math.exp(-lambda);
  let k = 0, p = 1;
  do {
    k++;
    p *= rng();
  } while (p > L);
  return k - 1;
}

// ---------- Ajuste de distribución ----------
// A partir de (media, varianza) estimadas empíricamente, decide si hay sobredispersión
// real (varianza > media, típico en faltas/tarjetas) y devuelve el parámetro r de la
// Binomial Negativa. Si NO hay sobredispersión detectable, se cae a Poisson (no se
// fuerza NB donde los datos no lo justifican).
function ajustarDistribucion(media, varianza) {
  if (media === null || varianza === null || !(varianza > media * 1.05)) {
    return { tipo: "poisson", media, sobredispersion: false };
  }
  const r = (media * media) / (varianza - media);
  return { tipo: "binomial_negativa", media, r, sobredispersion: true };
}

// ---------- Simulación Monte Carlo ----------
// NB como mezcla Gamma-Poisson: lambda_i ~ Gamma(r, media/r), X_i ~ Poisson(lambda_i).
// "semilla" es opcional — si se pasa, la simulación es 100% reproducible (mismos datos
// de entrada => mismo resultado, siempre). Sin semilla, cae a Math.random() (no determinista).
function simularDistribucion(ajuste, nSimulaciones, semilla) {
  const rng = semilla !== undefined && semilla !== null ? crearGeneradorSemilla(semilla) : Math.random;
  const muestras = new Array(nSimulaciones);
  if (ajuste.tipo === "binomial_negativa" && ajuste.r > 0 && isFinite(ajuste.r)) {
    const escala = ajuste.media / ajuste.r;
    for (let i = 0; i < nSimulaciones; i++) {
      const lambda_i = muestraGamma(ajuste.r, escala, rng);
      muestras[i] = muestraPoisson(lambda_i, rng);
    }
  } else {
    for (let i = 0; i < nSimulaciones; i++) muestras[i] = muestraPoisson(ajuste.media, rng);
  }
  return muestras;
}

function resumenDistribucion(muestras) {
  const ordenadas = muestras.slice().sort((a, b) => a - b);
  const n = ordenadas.length;
  const percentil = p => ordenadas[Math.min(n - 1, Math.floor(p * n))];
  const media = muestras.reduce((a, b) => a + b, 0) / n;
  const conteo = {};
  muestras.forEach(v => { conteo[v] = (conteo[v] || 0) + 1; });
  let moda = percentil(0.5), maxConteo = 0;
  for (const [v, c] of Object.entries(conteo)) { if (c > maxConteo) { maxConteo = c; moda = Number(v); } }
  const desvio = Math.sqrt(muestras.reduce((a, v) => a + Math.pow(v - media, 2), 0) / n);
  return {
    media: Number(media.toFixed(2)),
    mediana: percentil(0.5),
    moda,
    desvio: Number(desvio.toFixed(2)),
    percentiles: { p10: percentil(0.10), p25: percentil(0.25), p50: percentil(0.50), p75: percentil(0.75), p90: percentil(0.90) }
  };
}

// Histograma real de las simulaciones — usado para mostrar la distribución en la
// interfaz (no una curva teórica dibujada aparte, la distribución simulada tal cual).
function calcularHistograma(muestras) {
  const conteo = {};
  muestras.forEach(v => { conteo[v] = (conteo[v] || 0) + 1; });
  const n = muestras.length;
  return Object.keys(conteo).map(Number).sort((a, b) => a - b)
    .map(valor => ({ valor, prob: Number((conteo[valor] / n).toFixed(4)) }));
}

// Para cada línea .5, P(Over) = proporción de simulaciones que superan la línea.
// Over 24.5 => X>=25 (X>24.5, correcto para enteros). Sin Push posible en líneas .5.
function probabilidadesPorLinea(muestras, lineas) {
  const n = muestras.length;
  return lineas.map(linea => {
    const cumplen = muestras.filter(v => v > linea).length;
    const over = cumplen / n;
    return { linea, over: Number((over * 100).toFixed(1)), under: Number(((1 - over) * 100).toFixed(1)) };
  });
}

// La línea justa es la .5 más cercana a 50/50 Over/Under, no la media redondeada.
// Se buscan las 5 líneas a mostrar (2 inferiores, la central, 2 superiores) alrededor
// de esa línea justa.
// Muestrea N valores a partir de una distribución EXACTA ya calculada (no una fórmula
// como Poisson/Binomial Negativa) — hace falta para Goles, que arma la distribución del
// total a partir de una matriz de probabilidades local×visitante (no de un solo
// parámetro). Con la misma semilla, el mismo array de reproducibilidad de siempre.
function muestrearDesdePMF(valores, probs, nSimulaciones, semilla) {
  const rng = semilla !== undefined && semilla !== null ? crearGeneradorSemilla(semilla) : Math.random;
  const cdf = [];
  let acumulado = 0;
  for (let i = 0; i < probs.length; i++) { acumulado += probs[i]; cdf.push(acumulado); }

  const muestras = new Array(nSimulaciones);
  for (let i = 0; i < nSimulaciones; i++) {
    const u = rng();
    let idx = cdf.findIndex(c => u <= c);
    if (idx === -1) idx = valores.length - 1;
    muestras[i] = valores[idx];
  }
  return muestras;
}

function calcularLineasYProbabilidades(muestras, mediaCentro) {
  const n = muestras.length;
  const candidatas = [];
  for (let base = Math.floor(mediaCentro) - 4; base <= Math.floor(mediaCentro) + 4; base++) candidatas.push(base + 0.5);

  let lineaJusta = candidatas[0], mejorDist = 1;
  candidatas.forEach(linea => {
    const over = muestras.filter(v => v > linea).length / n;
    const dist = Math.abs(over - 0.5);
    if (dist < mejorDist) { mejorDist = dist; lineaJusta = linea; }
  });

  // Las 5 líneas van centradas en la línea justa — salvo que eso empuje alguna por
  // debajo de 0.5 (pasa con mercados de expectativa muy baja, ej. un partido con pocos
  // goles esperados). Una línea negativa no tiene sentido para un conteo de eventos, así
  // que en ese caso se corre toda la ventana hacia arriba en vez de dejarla salir de rango.
  let inicio = lineaJusta - 2;
  if (inicio < 0.5) inicio = 0.5;
  const cincoLineas = [inicio, inicio + 1, inicio + 2, inicio + 3, inicio + 4];
  return { lineaJusta, lineas: probabilidadesPorLinea(muestras, cincoLineas) };
}

module.exports = {
  MODEL_VERSION, MODEL_VERSION_REMATES, MODEL_VERSION_TARJETAS, MODEL_VERSION_GOLES, MODEL_VERSION_TIROS_ARCO, MODEL_VERSION_CORNERS, MODEL_VERSION_RESULTADO,
  pesosDecaimiento, mediaPonderada, varianzaPonderada, muestraEfectiva, muestraEfectivaCombinada,
  shrinkage, ajustarDistribucion, simularDistribucion, resumenDistribucion,
  calcularHistograma, calcularLineasYProbabilidades, semillaDesdeTexto, muestrearDesdePMF
};
