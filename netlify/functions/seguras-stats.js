// Estadísticas de rendimiento de las Líneas bankers (pantalla 📊 y etiquetas de contexto
// de cada línea). Lee la simulación hacia atrás (bt:liga:*) y devuelve todo agregado.
//   GET ?periodo=7 | 30 | todo   (por defecto todo)
// Respuesta: { total:[ok,t], dias:{dia:[ok,t]} (últimos 30), ligas:{id:{nombre, m:{tipo:[ok,t]}}},
//              equipos:{id:{n, l, L:{tipo:[ok,t]}, V:{tipo:[ok,t]}}},
//              comb:{"liga|mercadoIdx|lado|racha|etq":[ok,t]} (también con "*" en liga y/o etq), generado }
// comb = "combinaciones parecidas" de cada línea: liga, mercado, si es del local / visitante /
// total, racha (10 = 10/10, 9 = 9/10…) y lo que concede el rival (etiqueta). La app toma la más
// específica que tenga suficientes casos.
// Se guarda en caché (stats:cache:{periodo}) por 6 horas; el backtest la borra al rearmarse.

const { connectLambda, getStore } = require("@netlify/blobs");
const { LIGAS_OBJETIVO } = require("./lib/partidos-comun");
const { TIPOS } = require("./lib/seguras-backtest");

// Solo cuentan (y solo se muestran en la app) las líneas cuyo % esperado es de 80% o más.
const UMBRAL_ESPERADO = 0.8;

exports.handler = async function (event) {
  connectLambda(event);
  const params = event.queryStringParameters || {};
  const periodo = ["7", "30"].includes(params.periodo) ? params.periodo : "todo";
  const store = getStore("seguras");
  try {
    const cache = await store.get(`stats:cache:${periodo}`, { type: "json" }).catch(() => null);
    if (cache && cache.umbral === UMBRAL_ESPERADO && Date.now() - new Date(cache.calculado).getTime() < 6 * 3600 * 1000) return responder(200, cache);

    const hoy = Math.floor(Date.now() / 86400000);
    const desde = periodo === "todo" ? -Infinity : hoy - Number(periodo);
    const equiposNombres = (await store.get("bt:equipos", { type: "json" }).catch(() => null)) || {};
    const docs = await Promise.all(LIGAS_OBJETIVO.map(id => store.get(`bt:liga:${id}`, { type: "json" }).catch(() => null)));

    const sumar = (obj, k, ok) => { const a = obj[k] || (obj[k] = [0, 0]); a[0] += ok; a[1] += 1; };
    const rachaDe = (n, t) => t === 10 ? n : Math.round(n / t * 10);

    // 1) Combinaciones parecidas con TODO el historial (sin importar el período): de acá sale
    //    el % esperado de cada línea.
    const comb = {};
    docs.forEach(doc => {
      if (!doc) return;
      doc.filas.forEach(([dia, mi, lado, teamId, ok, n, t, etq]) => {
        if (n === undefined || !t) return;
        const r = rachaDe(n, t);
        [[doc.ligaId, etq], [doc.ligaId, "*"], ["*", etq], ["*", "*"]].forEach(([lg, eq]) => sumar(comb, `${lg}|${mi}|${lado}|${r}|${eq}`, ok));
      });
    });
    // Misma lógica que la app (segEsperado): la combinación más específica con 30+ casos.
    const esperado = (lg, mi, lado, r, etq) => {
      for (const [l, e] of [[lg, etq], [lg, "*"], ["*", etq], ["*", "*"]]) {
        const a = comb[`${l}|${mi}|${lado}|${r}|${e}`];
        if (a && a[1] >= 30) return a[0] / a[1];
      }
      return null;
    };

    // 2) Estadísticas SOLO de las líneas que la app muestra: % esperado de 80% o más
    //    (Daniel, 20/12/2026: "las estadísticas deberían estar sobre esos pronósticos").
    const total = [0, 0], dias = {}, ligas = {}, equipos = {};
    let descartadas = 0;
    docs.forEach(doc => {
      if (!doc) return;
      const L = ligas[doc.ligaId] = { nombre: doc.nombre, m: {} };
      doc.filas.forEach(([dia, mi, lado, teamId, ok, n, t, etq]) => {
        if (n === undefined || !t) return;
        const esp = esperado(doc.ligaId, mi, lado, rachaDe(n, t), etq);
        if (esp === null || esp < UMBRAL_ESPERADO) { if (dia >= desde) descartadas++; return; }
        if (dia >= hoy - 30) sumar(dias, dia, ok);
        if (dia < desde) return;
        const tipo = TIPOS[mi];
        total[0] += ok; total[1] += 1;
        sumar(L.m, tipo, ok);
        if (lado < 2 && teamId) {
          const e = equipos[teamId] || (equipos[teamId] = { n: (equiposNombres[teamId] || {}).n || String(teamId), l: doc.ligaId, L: {}, V: {} });
          sumar(lado === 0 ? e.L : e.V, tipo, ok);
        }
      });
    });
    const estado = await store.get("bt:estado", { type: "json" }).catch(() => null);
    const out = { periodo, calculado: new Date().toISOString(), generado: estado && estado.generado, total, dias, ligas, equipos, comb, descartadas, umbral: UMBRAL_ESPERADO };
    await store.setJSON(`stats:cache:${periodo}`, out);
    return responder(200, out);
  } catch (err) {
    return responder(502, { error: "No se pudieron calcular las estadísticas.", detalle: err.message });
  }
};

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
