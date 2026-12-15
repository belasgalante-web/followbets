// Limpieza, para correr a mano (no es programada, se dispara visitando su URL directamente)
// cada vez que Daniel agrega variantes nuevas a arbitros-mapeo.js y redeploya. Recorre todas
// las claves "arbitro:*" ya guardadas (tanto las con id como las temporales "_sinid_") y las
// vuelve a resolver contra el mapeo ACTUAL, fusionando lo que ahora matchee a un mismo id.
// De paso, repara nombres que hayan quedado con la codificación rota (mojibake) de versiones
// anteriores de este sistema, tanto en las claves como en la lista de pendientes.
//
// Es segura de correr más de una vez: si ya no hay nada para fusionar ni reparar, no hace nada.
//
// Con cientos de árbitros guardados, Netlify Blobs devuelve la lista en varias "páginas" (no
// todo de una), y leer/escribir de a una clave por vez tarda demasiado y arriesga que Netlify
// corte la función a la mitad. Por eso acá: 1) recorremos TODAS las páginas de list(), no solo
// la primera, y 2) las lecturas y escrituras van en paralelo, por lotes.

const { getStore, connectLambda } = require("@netlify/blobs");
const { resolverClave, esIdValido, repararMojibake, normalizarParaMatch, conCharsetUTF8 } = require("./lib/arbitros-comun");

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

  const blobs = await listarTodo(store, "arbitro:");

  // Fase 1: leemos TODAS las claves en paralelo (por lotes), calculando de paso a qué clave
  // nueva corresponde cada una. Si la lectura de alguna falla, no la descartamos en silencio:
  // la marcamos como "ok:false" para poder anular después TODO el grupo al que pertenece (ver
  // fase 2) — así evitamos escribir una versión incompleta encima de una clave que a lo mejor
  // ya tenía datos buenos.
  const leidos = await porLotes(blobs, TAMANO_LOTE, async (b) => {
    const claveVieja = b.key;
    const sufijo = claveVieja.slice("arbitro:".length);

    // Solo dejamos una clave intacta si su sufijo es LITERALMENTE un id conocido del mapeo
    // (por ejemplo "arb001"). Cualquier otra cosa — un pendiente con prefijo "_sinid_", o
    // texto de nombre suelto que haya quedado de una versión anterior de este sistema — se
    // repara (por si tiene la codificación rota) y se vuelve a intentar resolver contra el
    // mapeo actual.
    let claveNueva;
    if (esIdValido(sufijo)) {
      claveNueva = claveVieja;
    } else {
      const nombreCrudo = sufijo.replace(/^_sinid_/, "");
      const nombreReparado = repararMojibake(nombreCrudo);
      claveNueva = resolverClave(nombreReparado).clave;
    }

    try {
      let historial = await store.get(claveVieja, { type: "json" }) || [];
      // De paso, reparamos el nombre crudo guardado en cada partido (el que se muestra en los
      // pendientes), por si quedó con la codificación rota de antes de este cambio.
      historial = historial.map(p => p.arbitroNombreCrudo
        ? { ...p, arbitroNombreCrudo: repararMojibake(p.arbitroNombreCrudo) }
        : p
      );
      return { claveVieja, claveNueva, historial, ok: true };
    } catch (e) {
      return { claveVieja, claveNueva, ok: false };
    }
  });

  // Fase 2: agrupamos en memoria (rápido, sin llamadas a la red). Un solo fallo de lectura
  // "contamina" TODO el grupo al que pertenece esa clave — ese grupo entero queda sin tocar
  // esta corrida, en vez de arriesgarnos a escribirlo con datos incompletos.
  const grupos = new Map(); // claveNueva -> { partidos: [...], clavesViejas: Set, contaminado: bool }
  for (const r of leidos) {
    if (!grupos.has(r.claveNueva)) grupos.set(r.claveNueva, { partidos: [], clavesViejas: new Set(), contaminado: false });
    const grupo = grupos.get(r.claveNueva);
    if (!r.ok) { grupo.contaminado = true; continue; }
    grupo.clavesViejas.add(r.claveVieja);
    for (const p of r.historial) {
      if (!grupo.partidos.some(x => x.fixtureId === p.fixtureId)) grupo.partidos.push(p);
    }
  }

  // Fase 3: escribimos (y borramos lo viejo) en paralelo, por lotes. Solo tocamos los grupos
  // que realmente cambiaron y que se pudieron leer completos.
  const grupoEntries = [...grupos.entries()];
  let fusionados = 0, sinCambios = 0, saltadosPorErrorLectura = 0;
  const detalle = [];

  await porLotes(grupoEntries, TAMANO_LOTE, async ([claveNueva, grupo]) => {
    if (grupo.contaminado) { saltadosPorErrorLectura++; return; }
    const eraUnaSolaClaveIgualALaNueva = grupo.clavesViejas.size === 1 && grupo.clavesViejas.has(claveNueva);
    if (eraUnaSolaClaveIgualALaNueva) {
      sinCambios++;
      return;
    }
    await store.setJSON(claveNueva, grupo.partidos);
    await Promise.all([...grupo.clavesViejas].filter(cv => cv !== claveNueva).map(cv => store.delete(cv)));
    fusionados++;
    detalle.push({ claveNueva, clavesFusionadas: [...grupo.clavesViejas], partidos: grupo.partidos.length });
  });

  // Reparamos y deduplicamos también la lista de pendientes en sí (la que Daniel revisa a mano).
  // Es compatible con el formato viejo (solo texto) por si todavía no se migró.
  let pendientesActualizados = null;
  try {
    const pendientes = await store.get("arbitros:pendientes", { type: "json" });
    if (pendientes && pendientes.length) {
      const reparados = pendientes.map(p => {
        const esFormatoViejo = typeof p === "string";
        const nombre = repararMojibake(esFormatoViejo ? p : p.nombre);
        const pais = esFormatoViejo ? null : repararMojibake(p.pais);
        return { nombre, pais };
      });
      const vistos = new Set();
      const dedup = [];
      for (const entrada of reparados) {
        const norm = normalizarParaMatch(entrada.nombre);
        if (!vistos.has(norm)) { vistos.add(norm); dedup.push(entrada); }
      }
      // Sacamos de la lista los que ya se resolvieron a un id real gracias al mapeo actual.
      const todaviaPendientes = dedup.filter(e => !resolverClave(e.nombre).mapeado);
      await store.setJSON("arbitros:pendientes", todaviaPendientes);
      pendientesActualizados = todaviaPendientes;
    }
  } catch (e) {
    // No había cola de pendientes todavía: no hay nada que reparar acá.
  }

  return {
    statusCode: 200,
    body: JSON.stringify({
      totalClavesVistas: blobs.length,
      arbitrosFusionados: fusionados,
      arbitrosSinCambios: sinCambios,
      saltadosPorErrorLectura,
      detalle,
      pendientesActualizados
    })
  };
};

exports.handler = async function (event) {
  return conCharsetUTF8(await handlerInterno(event));
};
