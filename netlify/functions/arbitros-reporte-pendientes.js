// Reporte filtrado de árbitros pendientes (sin id todavía), para correr a mano visitando su
// URL. No modifica nada — solo lee y devuelve un JSON armado para facilitar la revisión.
//
// El filtro no adivina el país por el nombre (poco confiable) — usa algo más sólido: en qué
// competiciones dirigió cada uno, dato que ya tenemos guardado en cada partido. Un árbitro
// que dirigió en Liga Profesional, La Liga, Premier League, Serie A, o en Libertadores/
// Sudamericana/Recopa (copas de clubes sudamericanas) cae en "relevantes". Uno que SOLO
// aparece en copas de participación internacional mixta (Champions, Europa League, Mundial,
// Eliminatorias, etc.) — donde no se puede inferir el país por la competición en sí — cae en
// "sinConfirmar", separado, para que Daniel decida caso por caso si le importa.
//
// Con ~900 árbitros pendientes, leerlos uno por uno en secuencia tarda demasiado y Netlify
// corta la función antes de que termine (se ve como página en blanco). Por eso acá las
// lecturas van en paralelo, por lotes — es un reporte de solo lectura, no hay ninguna
// escritura de por medio, así que no hay ningún riesgo de consistencia por leer todo junto.

const { getStore, connectLambda } = require("@netlify/blobs");

const { conCharsetUTF8 } = require("./lib/arbitros-comun");
// Ligas que permiten inferir relevancia con confianza (país o ámbito continental de clubes).
const LIGAS_RELEVANTES = new Set([
  128, 130, 810, 1178, 517,  // Argentina
  13, 11, 541,               // Copa Libertadores, Sudamericana, Recopa (clubes sudamericanos — Argentina y Brasil)
  140, 143, 556,             // España
  39, 48, 45, 528,           // Inglaterra
  135, 137, 547,             // Italia
  71, 73, 632,               // Brasil (Serie A, Copa do Brasil, Supercopa do Brasil)
  61, 66, 65, 526,           // Francia (Ligue 1, Coupe de France, Coupe de la Ligue, Trophée des Champions)
  78, 81, 529,               // Alemania (Bundesliga, DFB Pokal, Super Cup)
  88, 543,                   // Holanda (Eredivisie, Super Cup)
  94, 550, 97,               // Portugal (Primeira Liga, Super Cup, Taça da Liga)
  203, 551,                  // Turquía (Süper Lig, Super Cup)
  2, 3, 848, 531,            // Champions League, Europa League, Conference League, Supercopa Europa
                             // (antes quedaban afuera por mezclar demasiados países no cubiertos — ahora que
                             // sumamos Francia/Alemania/Holanda/Portugal/Turquía a España/Inglaterra/Italia,
                             // cubrimos la gran mayoría de los países que participan en estas copas)
  262, 857, 264,             // México (Liga MX, Campeón de Campeones, Copa MX)
  253                        // Estados Unidos (Major League Soccer) — sin copa continental a pedido del usuario
]);
// Quedan afuera del filtro directo (participación internacional mixta, no permite inferir país):
// Eliminatorias Sudamericanas(34), Copa América(9), Mundial(1), Mundial de Clubes(15),
// Eliminatorias UEFA(32), Eurocopa(4), Nations League(5), competiciones de CONCACAF (a pedido del usuario).

const TAMANO_LOTE = 50;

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

  // Con ?solo=relevantes, no se incluye la lista sinConfirmar en la respuesta — mucho más
  // liviano para revisar de a tandas, ya que esa lista completa puede pesar bastante.
  const soloRelevantes = (event.queryStringParameters || {}).solo === "relevantes";

  const blobs = await listarTodo(store, "arbitro:_sinid_");

  const clasificados = await porLotes(blobs, TAMANO_LOTE, async (b) => {
    let historial = [];
    try {
      historial = await store.get(b.key, { type: "json" }) || [];
    } catch (e) {
      return null;
    }
    if (!historial.length) return null;

    const ligasDelArbitro = [...new Set(historial.map(p => p.liga))];
    const tieneRelevante = historial.some(p => LIGAS_RELEVANTES.has(p.ligaId));
    const nombres = [...new Set(historial.map(p => p.arbitroNombreCrudo).filter(Boolean))];
    const paises = [...new Set(historial.map(p => p.arbitroPais).filter(Boolean))];

    return {
      relevante: tieneRelevante,
      entrada: { clave: b.key, nombres, paises, ligas: ligasDelArbitro, partidos: historial.length }
    };
  });

  const relevantes = [];
  const sinConfirmar = [];
  for (const c of clasificados) {
    if (!c) continue;
    (c.relevante ? relevantes : sinConfirmar).push(c.entrada);
  }

  const cuerpo = {
    totalRelevantes: relevantes.length,
    totalSinConfirmar: sinConfirmar.length,
    relevantes
  };
  if (!soloRelevantes) cuerpo.sinConfirmar = sinConfirmar;

  return {
    statusCode: 200,
    body: JSON.stringify(cuerpo)
  };
};

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
