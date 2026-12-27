// TEMPORAL (borrar antes de publicar): suma a la carga de Argentina los clubes ascendidos que no estaban
// en la temporada base 2024-25. basquet-historial pide solo sus cruces en las vueltas siguientes.
const { connectLambda } = require("@netlify/blobs");
const { leer, guardar, pedirApi } = require("./basquet-ligas").interno;
exports.handler = async function (event) {
  connectLambda(event);
  const salir = o => ({ statusCode: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(o) });
  try {
    const lista = (await leer("liga:18")) || [];
    if ((event.queryStringParameters || {}).sumar !== "1") return salir({ lista });
    if (!lista.length) return salir({ error: "sin lista" });
    const hallados = [];
    for (const q of ["lanus", "chivilcoy"]) {
      const r = await pedirApi(`/teams?search=${q}`, 95);
      hallados.push(...(r || []).map(t => ({ id: t.id, nombre: t.name, pais: t.country && t.country.name })));
    }
    const nuevos = hallados.filter(t => t.pais === "Argentina" && !/\bW\b|women|U\d\d/i.test(t.nombre) && !lista.includes(t.id));
    if (nuevos.length && nuevos.length <= 2) await guardar("liga:18", [...lista, ...nuevos.map(t => t.id)]);
    return salir({ hallados, nuevos, guardado: nuevos.length > 0 && nuevos.length <= 2 });
  } catch (e) { return salir({ error: e.message }); }
};
