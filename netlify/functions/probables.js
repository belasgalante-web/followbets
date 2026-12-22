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
      if (!fid || !Array.isArray(b.equipos) || !b.equipos.length) return respond(400, { error: "Faltan fixtureId o equipos" });
      const equipos = b.equipos.map(e => ({
        teamId: Number(e.teamId), formation: String(e.formation || "").slice(0, 12),
        lineas: (e.lineas || []).map(l => (l || []).map(j => ({ name: String(j.name || "").slice(0, 60), id: j.id ? Number(j.id) : null })))
      })).filter(e => e.teamId && e.lineas.length);
      const dato = { fixtureId: Number(fid), fecha: b.fecha || null, fuente: String(b.fuente || "").slice(0, 60), url: String(b.url || "").slice(0, 400), equipos, actualizado: new Date().toISOString() };
      await store.setJSON(`fx:${fid}`, dato);
      if (dato.fecha) {
        const k = `dia:${dato.fecha}`;
        const lista = (await store.get(k, { type: "json" }).catch(() => null)) || [];
        if (!lista.includes(dato.fixtureId)) { lista.push(dato.fixtureId); await store.setJSON(k, lista); }
      }
      return respond(200, { ok: true, guardado: dato });
    }
    if (q.borrar) {
      if (!process.env.PROBABLES_KEY || q.key !== process.env.PROBABLES_KEY) return respond(401, { error: "Clave incorrecta" });
      await store.delete(`fx:${String(q.fixture).replace(/\D/g, "")}`);
      return respond(200, { ok: true });
    }
    if (q.fecha) return respond(200, { fixtures: (await store.get(`dia:${q.fecha}`, { type: "json" }).catch(() => null)) || [] });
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
