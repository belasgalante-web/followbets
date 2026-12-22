// Alineaciones PROBABLES por partido (21/12, pedido de Daniel). Las carga una tarea diaria de
// Claude que lee las probables publicadas por medios (Olé/TyC para Argentina, Marca/AS para
// España, Gazzetta para Italia, etc.) y las guarda acá; la ficha de partido (Formaciones) las
// muestra con "Probable · Fuente: …" hasta que la API publica la alineación oficial.
//
// Leer (público, lo usa la app):  GET ?fixture=1234567  → { probable: {...} | null }
// Listar un día (para la tarea):  GET ?fecha=2026-12-22 → { fixtures: [ids con probable] }
// Guardar (protegido):            POST con JSON {
//    key: <PROBABLES_KEY>, fixtureId, fuente, url,
//    equipos: [ { teamId, formation: "4-3-3",
//                 lineas: [ [ {name,id?} ],  ← arquero
//                           [ ...defensores de derecha a izquierda ], [ ...medios ], [ ...delanteros ] ] }, ... ]
// }
// Desde 22/12 también el ÁRBITRO DESIGNADO (antes de que la API lo publique). En el POST:
//    arbitro: { nombre: "Yael Falcón Pérez", fuente, url }   (equipos pasa a ser opcional si
//    viene arbitro; un POST solo con arbitro conserva la probable ya guardada y viceversa).
//    La app lo usa como si fuera fixture.referee mientras la API no traiga uno, sin aviso.
//    ?fecha= devuelve también arbitros:[ids con árbitro designado].
// Borrar (protegido):             GET ?fixture=1234567&borrar=1&key=<PROBABLES_KEY>
const { getStore, connectLambda } = require("@netlify/blobs");

exports.handler = async function (event) {
  connectLambda(event);
  const store = getStore("probables");
  const q = event.queryStringParameters || {};
  try {
    if (event.httpMethod === "POST") {
      let b;
      try { b = JSON.parse(event.body || "{}"); } catch (e) { return respond(400, { error: "JSON inválido" }); }
      if (!process.env.PROBABLES_KEY || b.key !== process.env.PROBABLES_KEY) return respond(401, { error: "Clave incorrecta" });
      const fid = String(b.fixtureId || "").replace(/\D/g, "");
      const traeEquipos = Array.isArray(b.equipos) && b.equipos.length;
      const traeArbitro = b.arbitro && String(b.arbitro.nombre || "").trim();
      if (!fid || (!traeEquipos && !traeArbitro)) return respond(400, { error: "Faltan fixtureId y equipos o arbitro" });
      const previo = (await store.get(`fx:${fid}`, { type: "json" }).catch(() => null)) || {};
      const dato = { ...previo, fixtureId: Number(fid), fecha: b.fecha || previo.fecha || null, actualizado: new Date().toISOString() };
      if (traeEquipos) {
        dato.equipos = b.equipos.map(e => ({
          teamId: Number(e.teamId), formation: String(e.formation || "").slice(0, 12),
          lineas: (e.lineas || []).map(l => (l || []).map(j => ({ name: String(j.name || "").slice(0, 60), id: j.id ? Number(j.id) : null })))
        })).filter(e => e.teamId && e.lineas.length);
        dato.fuente = String(b.fuente || "").slice(0, 60);
        dato.url = String(b.url || "").slice(0, 400);
      }
      if (traeArbitro) {
        dato.arbitro = { nombre: String(b.arbitro.nombre).trim().slice(0, 80), fuente: String(b.arbitro.fuente || "").slice(0, 60), url: String(b.arbitro.url || "").slice(0, 400) };
      }
      await store.setJSON(`fx:${fid}`, dato);
      if (dato.fecha) {
        for (const [k, va] of [[`dia:${dato.fecha}`, traeEquipos], [`arb:${dato.fecha}`, traeArbitro]]) {
          if (!va) continue;
          const lista = (await store.get(k, { type: "json" }).catch(() => null)) || [];
          if (!lista.includes(dato.fixtureId)) { lista.push(dato.fixtureId); await store.setJSON(k, lista); }
        }
      }
      return respond(200, { ok: true, guardado: dato });
    }
    if (q.borrar) {
      if (!process.env.PROBABLES_KEY || q.key !== process.env.PROBABLES_KEY) return respond(401, { error: "Clave incorrecta" });
      await store.delete(`fx:${String(q.fixture).replace(/\D/g, "")}`);
      return respond(200, { ok: true });
    }
    if (q.fecha) return respond(200, {
      fixtures: (await store.get(`dia:${q.fecha}`, { type: "json" }).catch(() => null)) || [],
      arbitros: (await store.get(`arb:${q.fecha}`, { type: "json" }).catch(() => null)) || []
    });
    if (!q.fixture) return respond(400, { error: "Pasá ?fixture=ID" });
    const p = await store.get(`fx:${String(q.fixture).replace(/\D/g, "")}`, { type: "json" }).catch(() => null);
    return respond(200, { probable: p || null });
  } catch (e) {
    return respond(500, { error: e.message });
  }
};

function respond(status, obj) {
  return { statusCode: status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(obj) };
}
