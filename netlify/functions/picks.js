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

exports.handler = async function (event) {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  try {
    const store = crearStore();
    const params = event.queryStringParameters || {};

    // ---------- LECTURA (pública) ----------
    if (event.httpMethod === "GET" || params.action === "list") {
      const { blobs } = await store.list();
      const picks = [];
      for (const b of blobs) {
        const data = await store.get(b.key, { type: "json" });
        if (data) picks.push(data);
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
