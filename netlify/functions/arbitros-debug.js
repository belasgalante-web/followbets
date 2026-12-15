// Diagnóstico rápido: confirma cuántos árbitros hay cargados en el mapeo REALMENTE desplegado
// (para descartar que Netlify esté sirviendo una versión vieja) y prueba la resolución contra
// unos cuantos nombres que sabemos que deberían matchear. No toca nada — solo lee y devuelve info.

const { getStore, connectLambda } = require("@netlify/blobs");
const { resolverClave, esIdValido, normalizarParaMatch, conCharsetUTF8 } = require("./lib/arbitros-comun");
const MAPEO = require("./lib/arbitros-mapeo");

const PRUEBAS = [
  "Facundo Tello", "F. Tello", "Darío Herrera", "D. Herrera",
  "P. Dovalo", "Pablo Dóvalo", "N. Arasa", "Nazareno Arasa",
  "S. Zunino", "Sebastian Zunino", "Bryan Ferreyra", "B. Ferreyra"
];

// Cantidad de partidos que sabíamos que tenían estos árbitros según el último reporte de
// "relevantes" (antes de mapear) — nos sirve para confirmar que los datos viejos siguen
// completos y no se perdieron en el camino.
const ESPERADOS = {
  "arb043": 16, // Facundo Tello
  "arb034": 50, // Darío Herrera
  "arb105": 44, // P. Dovalo
  "arb101": 43, // N. Arasa
  "arb119": 43, // S. Zunino
  "arb001": 18  // Bryan Ferreyra (referencia, ya sabíamos que este estaba bien)
};

const TAMANO_LOTE = 40;

async function listarTodo(store, prefix) {
  let todos = [];
  let cursor;
  do {
    const resultado = await store.list({ prefix, cursor });
    todos = todos.concat(resultado.blobs);
    cursor = resultado.cursor;
  } while (cursor);
  return todos;
}

async function porLotes(items, tamano, fn) {
  const resultados = [];
  for (let i = 0; i < items.length; i += tamano) {
    const lote = items.slice(i, i + tamano);
    resultados.push(...await Promise.all(lote.map(fn)));
  }
  return resultados;
}

async function handlerInterno(event) {
  connectLambda(event);
  const store = getStore("arbitros");

  const totalIds = Object.keys(MAPEO).length;
  const primerosIds = Object.keys(MAPEO).slice(0, 5);
  const ultimosIds = Object.keys(MAPEO).slice(-5);

  const resultadosPrueba = PRUEBAS.map(nombre => ({
    nombre,
    resultado: resolverClave(nombre)
  }));

  const chequeoArbXXX = [];
  for (const [id, esperado] of Object.entries(ESPERADOS)) {
    let partidosReales = null;
    try {
      const v = await store.get(`arbitro:${id}`, { type: "json" });
      partidosReales = v ? v.length : 0;
    } catch (e) { partidosReales = 0; }
    chequeoArbXXX.push({ id, partidosEsperadosMinimo: esperado, partidosReales, ok: partidosReales >= esperado });
  }

  const chequeoStore = [];
  for (const nombre of PRUEBAS) {
    const claveSinId = `arbitro:_sinid_${normalizarParaMatch(nombre)}`;
    let existeSinId = false, partidosSinId = 0;
    try {
      const v = await store.get(claveSinId, { type: "json" });
      if (v) { existeSinId = true; partidosSinId = v.length; }
    } catch (e) {}
    chequeoStore.push({ nombre, claveSinId, existeSinId, partidosSinId });
  }

  // Búsqueda exhaustiva: recorremos TODAS las claves (no solo las que adivinamos) buscando
  // cualquiera cuyo nombre de clave, o el nombre crudo guardado en algún partido adentro,
  // contenga "herrera" o "tello" — así encontramos dónde está el dato real, sea cual sea
  // el nombre exacto bajo el que haya quedado guardado. De paso, en la misma pasada,
  // confirmamos a qué nombre de liga corresponden los IDs 48 y 528 según los datos REALES
  // ya guardados (no adivinado) — para confirmar antes de sacarlos del escaneo.
  const terminosBusqueda = ["herrera", "tello"];
  const idsLigaAVerificar = [48, 528];
  const nombresPorLigaId = {};
  const todasLasClaves = await listarTodo(store, "arbitro:");
  const hallazgos = [];
  await porLotes(todasLasClaves, TAMANO_LOTE, async (b) => {
    const claveMin = b.key.toLowerCase();
    const claveMatchea = terminosBusqueda.some(t => claveMin.includes(t));
    let historial = null;
    try {
      historial = await store.get(b.key, { type: "json" });
    } catch (e) {}
    for (const p of (historial || [])) {
      if (idsLigaAVerificar.includes(p.ligaId) && !nombresPorLigaId[p.ligaId]) {
        nombresPorLigaId[p.ligaId] = p.liga;
      }
    }
    const nombresCrudos = (historial || []).map(p => p.arbitroNombreCrudo).filter(Boolean);
    const contenidoMatchea = nombresCrudos.some(n => terminosBusqueda.some(t => n.toLowerCase().includes(t)));
    if (claveMatchea || contenidoMatchea) {
      hallazgos.push({
        clave: b.key,
        partidos: historial ? historial.length : 0,
        nombresCrudosUnicos: [...new Set(nombresCrudos)]
      });
    }
  });

  return {
    statusCode: 200,
    body: JSON.stringify({
      totalArbitrosEnMapeoDesplegado: totalIds,
      primerosIds,
      ultimosIds,
      pruebasDeResolucion: resultadosPrueba,
      chequeoArbXXX,
      chequeoStore,
      totalClavesEscaneadas: todasLasClaves.length,
      hallazgosHerreraOTello: hallazgos,
      nombresPorLigaId
    }, null, 2)
  };
};

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
