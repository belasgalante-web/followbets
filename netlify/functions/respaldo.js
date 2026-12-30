// Respaldo de los datos que la app guarda en el celular (29/12/2026, pedido de Daniel).
// En iPhone, la app agregada a la pantalla de inicio guarda todo (apuestas, Bank, escaleras, favoritos,
// modo admin…) en un espacio propio que se borra si se quita la app (por ejemplo, para tomar el ícono
// nuevo). Con esto se sube una copia al servidor y se recupera con un código.
//   POST {action:"guardar", datos:"<texto>", formato:"gzip64"|"json", claves:N, bytes:N} → {codigo}
//   POST {action:"restaurar", codigo:"ABCD-EFGH"} → {datos, formato, creado}
// Store "respaldos", clave r:{CODIGO} (sin guion). El servidor no abre los datos: los guarda tal cual.
const { getStore, connectLambda } = require("@netlify/blobs");
const crypto = require("crypto");

const LETRAS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin I, O, 0 ni 1 para que no se confundan
const respond = (code, obj) => ({ statusCode: code, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(obj) });
const limpiar = c => String(c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

exports.handler = async function (event) {
  if (event.httpMethod !== "POST") return respond(405, { error: "Solo POST." });
  try { connectLambda(event); } catch (e) {}
  let body;
  try { body = JSON.parse(event.body || "{}"); } catch (e) { return respond(400, { error: "Pedido inválido." }); }
  const store = getStore("respaldos");

  if (body.action === "guardar") {
    if (typeof body.datos !== "string" || !body.datos.length) return respond(400, { error: "No hay datos para guardar." });
    if (body.datos.length > 5.5 * 1024 * 1024) return respond(413, { error: "El respaldo es demasiado grande." });
    let codigo = "";
    const b = crypto.randomBytes(8);
    for (let i = 0; i < 8; i++) codigo += LETRAS[b[i] % LETRAS.length];
    await store.setJSON(`r:${codigo}`, {
      creado: new Date().toISOString(), formato: body.formato === "gzip64" ? "gzip64" : "json",
      claves: Number(body.claves) || null, bytes: Number(body.bytes) || null, datos: body.datos
    });
    return respond(200, { codigo: codigo.slice(0, 4) + "-" + codigo.slice(4) });
  }

  if (body.action === "restaurar") {
    const codigo = limpiar(body.codigo);
    if (codigo.length !== 8) return respond(400, { error: "El código tiene 8 letras o números." });
    const r = await store.get(`r:${codigo}`, { type: "json" }).catch(() => null);
    if (!r) return respond(404, { error: "No encontramos un respaldo con ese código." });
    return respond(200, { datos: r.datos, formato: r.formato, creado: r.creado, claves: r.claves });
  }

  return respond(400, { error: "Acción desconocida." });
};
