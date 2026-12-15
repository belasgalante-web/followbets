// Diagnóstico puntual, descartable — confirma si /teams?search= (sin &league=) encuentra
// bien equipos de NFL y de NCAA, después de sacar el parámetro de liga que probablemente
// rompía la búsqueda (NFL no aparecía, y en NCAA faltaban equipos como "Indiana").
//
// Uso: ?q=Indiana   (por defecto prueba varios términos representativos)
// Gasta 1 pedido por término.

const BASE_URL = "https://v1.american-football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return salida({ error: "Falta API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};
  const terminos = p.q ? [p.q] : ["Indiana", "Kansas City", "Chiefs", "Alabama"];

  const pedir = async q => {
    const resp = await fetch(`${BASE_URL}/teams?search=${encodeURIComponent(q)}`, { headers });
    const data = await resp.json();
    return { errores: data.errors && Object.keys(data.errors).length ? data.errors : null, resultados: (data.response || []).map(item => { const t = item.team || item; return { id: t.id, name: t.name }; }) };
  };

  try {
    const salidaPorTermino = {};
    for (const t of terminos) salidaPorTermino[t] = await pedir(t);
    return salida(salidaPorTermino);
  } catch (e) {
    return salida({ error: e.message });
  }
};

function salida(obj) {
  return { statusCode: 200, headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(obj, null, 2) };
}
