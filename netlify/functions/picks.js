const { getStore } = require("@netlify/blobs");

function respond(statusCode, body) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
    },
    body: JSON.stringify(body)
  };
}

function crearStore() {
  const opciones = { name: "tipster-picks" };
  // En despliegues manuales (arrastrar y soltar el ZIP) Netlify a veces no le pasa
  // automáticamente a la función los datos que necesita para usar Blobs. Si tenemos
  // estas dos variables configuradas, se los pasamos nosotros mismos.
  if (process.env.NETLIFY_SITE_ID && process.env.NETLIFY_BLOBS_TOKEN) {
    opciones.siteID = process.env.NETLIFY_SITE_ID;
    opciones.token = process.env.NETLIFY_BLOBS_TOKEN;
  }
  return getStore(opciones);
}

// 25/12: la carga automática de tipsters guardó dos veces el mismo pick (AllSportsPicks,
// Baish–Al Safa): una corrida lo tomó del mensaje con la foto y la siguiente, del mensaje con
// el texto, así que el "origenTg" no coincidía. Desde ahora el servidor no deja guardar un
// pick que ya existe para el mismo tipster con las mismas selecciones, venga de donde venga.
function firmaPick(p) {
  if (!p || !Array.isArray(p.legs) || !p.legs.length) return null;
  const legs = p.legs.map(l => [
    l.fixtureId, l.categoria, l.tipo, l.alcance, l.periodo, l.direccion, l.meta,
    l.seleccion, l.handicap, l.jugadorId, l.label
  ].map(v => (v === undefined || v === null ? "" : String(v).trim().toLowerCase())).join("|")).sort();
  return String(p.tipster || "") + "#" + legs.join("~");
}
function mismoOrigen(a, b) {
  return (a.origenTg && a.origenTg === b.origenTg) || (a.origenBot && a.origenBot === b.origenBot);
}
// Momento de creación que va en el id ("pick_<ms>_xxxx"); sirve para quedarse con el más viejo.
function creadoMs(p) {
  const m = /^pick_(\d+)_/.exec(p.id || "");
  return m ? Number(m[1]) : Infinity;
}
// 28/12 (Daniel: Tipsters tardaba unos 10 segundos en cargar): antes se leía un pick por vez y con
// ~270 picks la lista tardaba 15 s. Ahora se leen de a 40 al mismo tiempo (queda en ~1 s).
const LECTURAS_EN_PARALELO = 40;
async function leerTodos(store) {
  const { blobs } = await store.list();
  const keys = blobs.map(b => b.key);
  const leidos = new Array(keys.length);
  let i = 0;
  async function trabajador() {
    while (i < keys.length) {
      const n = i++;
      // Si una lectura falla, un reintento; si vuelve a fallar, se corta como antes (error 500).
      leidos[n] = await store.get(keys[n], { type: "json" })
        .catch(() => store.get(keys[n], { type: "json" }));
    }
  }
  await Promise.all(Array.from({ length: Math.min(LECTURAS_EN_PARALELO, keys.length) }, trabajador));
  return leidos.filter(Boolean);
}

exports.handler = async function (event) {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  try {
    const store = crearStore();
    const params = event.queryStringParameters || {};

    // ---------- LECTURA (pública) ----------
    if (event.httpMethod === "GET" || params.action === "list") {
      let picks = await leerTodos(store);
      // Si quedó algún pick de tipster externo repetido (mismo tipster y mismas selecciones),
      // se queda el más viejo y los demás se borran. Los picks propios de Daniel no se tocan.
      const vistos = new Map();
      const sobrantes = [];
      for (const p of [...picks].sort((a, b) => creadoMs(a) - creadoMs(b))) {
        if (!String(p.tipster || "").startsWith("tg-")) continue;
        const f = firmaPick(p);
        if (!f) continue;
        if (vistos.has(f)) sobrantes.push(p);
        else vistos.set(f, p);
      }
      if (sobrantes.length) {
        const ids = new Set(sobrantes.map(p => p.id));
        picks = picks.filter(p => !ids.has(p.id));
        for (const p of sobrantes) {
          console.log("picks: borro duplicado", p.id, "de", p.tipster, "(queda", vistos.get(firmaPick(p)).id + ")");
          await store.delete(p.id).catch(() => null);
        }
      }
      picks.sort((a, b) => new Date(b.publicadoEn) - new Date(a.publicadoEn));
      return respond(200, { picks });
    }

    // ---------- ESCRITURA (protegida por PIN) ----------
    if (event.httpMethod === "POST") {
      const body = JSON.parse(event.body || "{}");
      const pinEsperado = process.env.TIPSTER_PIN;

      if (!pinEsperado) {
        return respond(500, { error: "El servidor no tiene configurado TIPSTER_PIN. Agregalo en las variables de entorno de Netlify." });
      }
      // Desde 22/12 la tarea del bot de Telegram carga picks de tipsters externos con la clave de
      // tareas (PROBABLES_KEY) en vez del PIN.
      const conClave = process.env.PROBABLES_KEY && body.key === process.env.PROBABLES_KEY;
      if (body.pin !== pinEsperado && !conClave) {
        return respond(401, { error: "PIN incorrecto." });
      }

      // Solo confirma que el PIN es correcto — no escribe nada. La usa el desbloqueo de
      // "modo administrador" del lado del navegador (ver ?admin=1 en el frontend), para no
      // tener que intentar una escritura real solo para validar.
      if (body.action === "verificar-pin") {
        return respond(200, { ok: true });
      }

      if (body.action === "create") {
        const pick = body.pick;
        const tieneLegs = pick && Array.isArray(pick.legs) && pick.legs.length;
        if (!pick || (!pick.fixtureId && !tieneLegs)) return respond(400, { error: "Datos de pick incompletos." });
        // 25/12 (regla de Daniel): un pick sin cuota no es una apuesta ("me gustan los Bills" no
        // alcanza). Se rechaza venga de donde venga, suelto o combinada (la cuota es la del pick).
        const cuota = Number(String(pick.cuota === undefined || pick.cuota === null ? "" : pick.cuota).replace(",", "."));
        if (!(cuota > 1)) return respond(400, { error: "Pick sin cuota: no se carga. Una apuesta tiene que tener cuota (mayor a 1)." });
        pick.cuota = cuota;
        // 25/12: cada selección de un tipster externo tiene que traer el partido (los dos equipos),
        // para mostrarlo siempre a la izquierda. Las apuestas a futuro no tienen partido.
        if (String(pick.tipster || "").startsWith("tg-") && tieneLegs) {
          const sinPartido = pick.legs.some(l => l && l.categoria !== "futuro" && !(l.homeName && l.awayName));
          if (sinPartido) return respond(400, { error: "Una selección no trae el partido (homeName y awayName): no se carga." });
        }
        if (String(pick.tipster || "").startsWith("tg-")) {
          const firma = firmaPick(pick);
          const existente = (await leerTodos(store)).find(p => mismoOrigen(p, pick) || (firma && firmaPick(p) === firma));
          if (existente) return respond(200, { ok: true, duplicado: true, pick: existente });
        }
        const id = "pick_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
        pick.id = id;
        pick.publicadoEn = pick.publicadoEn || new Date().toISOString();
        await store.setJSON(id, pick);
        return respond(200, { ok: true, pick });
      }

      if (body.action === "delete") {
        if (!body.id) return respond(400, { error: "Falta el id del pick a eliminar." });
        await store.delete(body.id);
        return respond(200, { ok: true });
      }

      // Edición puntual de un pick ya publicado: por ahora solo el resultado manual (para
      // picks que quedan sin poder resolverse solos, por ejemplo por falta de estadísticas de
      // la API) y la fecha de publicación (para cargar picks de días atrás). El resto del pick
      // — selecciones, cuota, análisis — se mantiene intacto: no se reescribe entero para no
      // perder nada que no vino en "cambios".
      if (body.action === "update") {
        if (!body.id) return respond(400, { error: "Falta el id del pick a actualizar." });
        const existente = await store.get(body.id, { type: "json" });
        if (!existente) return respond(404, { error: "No se encontró ese pick." });
        const cambios = body.cambios || {};
        if ("resultadoManual" in cambios) existente.resultadoManual = cambios.resultadoManual || null;
        if ("publicadoEn" in cambios && cambios.publicadoEn) existente.publicadoEn = cambios.publicadoEn;
        // 26/12: corregir las selecciones (ej. pasar un mercado de jugador cargado "a mano" a uno que la
        // app resuelve sola). Misma cantidad de selecciones: cuota, tipster y origen no cambian.
        if (Array.isArray(cambios.legs) && cambios.legs.length === (existente.legs || []).length) existente.legs = cambios.legs;
        await store.setJSON(body.id, existente);
        return respond(200, { ok: true, pick: existente });
      }

      return respond(400, { error: "Acción inválida. Usá 'create', 'update' o 'delete'." });
    }

    return respond(405, { error: "Método no permitido." });
  } catch (e) {
    return respond(500, { error: "Error interno: " + e.message });
  }
};
