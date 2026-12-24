// MLB (24/12/2026): solo partidos y equipos, sin jugadores salvo el nombre del abridor. Mismas acciones
// y misma forma que nba.js. Historial 2020–2026: archivo propio (Retrosheet). Partidos nuevos y en vivo: ESPN.
// Los partidos terminados los va sumando al historial mlb-guardar.js (blob mlb/nuevos).
//   ?action=dia&fecha=  ·  partido&id=  ·  previa&local=&visitante=&antes=  ·  equipo&id=  ·  posiciones  ·  estado
const { connectLambda, getStore } = require("@netlify/blobs");
const { hoyArgentina, sumarDias, diaArgentina } = require("./lib/nba-comun");
const M = require("./lib/mlb-comun");
const ESPN = "https://site.api.espn.com/apis/site/v2/sports/baseball/mlb";

exports.handler = async function (event) {
  const p = event.queryStringParameters || {}, esEquipo = id => /^4\d{9}$/.test(id || "") && !!M.EQUIPOS[Number(id) - M.BASE];
  try {
    if (["previa", "equipo", "posiciones", "partido", "estado"].includes(p.action)) {
      connectLambda(event);
      const g = await getStore("mlb").get("nuevos", { type: "json" }).catch(e => { console.error("mlb nuevos", e.message); return null; });
      M.usarNuevos(g && g.partidos);
      if (p.action === "estado") return ok({ hasta: g ? g.hasta : null, guardados: g ? g.partidos.length : 0 }, 60);
    }
    //PRUEBA
    if (p.action === "comparar") return ok(await comparar(p.desde, p.hasta), 0);
    if (p.action === "dia") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(p.fecha || "")) return error(400, "Falta el parámetro 'fecha' (AAAA-MM-DD).");
      if (p.fecha.replace(/-/g, "") <= M.ULTIMA) return ok({ partidos: M.delDia(p.fecha) }, 86400);
      // ESPN agrupa por día del este de EE. UU.: un partido de las 00:30 de acá figura el día anterior.
      const dias = await Promise.all([sumarDias(p.fecha, -1), p.fecha].map(diaEspn)), mapa = new Map();
      dias.flat().forEach(x => { if (diaArgentina(x.inicio) === p.fecha) mapa.set(x.id, x); });
      const partidos = [...mapa.values()].sort((a, b) => a.inicio.localeCompare(b.inicio));
      const activo = partidos.some(x => M.enJuego(x.estado) || (x.estado === "NS" && Date.parse(x.inicio) < Date.now() + 10 * 60000));
      return ok({ partidos }, activo ? 20 : p.fecha >= hoyArgentina() ? 300 : 1800);
    }
    if (p.action === "partido") {
      if (!/^\d{10}$/.test(p.id || "")) return error(400, "Falta el parámetro 'id'.");
      const x = Number(p.id) >= M.BASE + M.HIST ? M.porId(p.id) : await pedir(`${ESPN}/summary?event=${Number(p.id) - M.BASE}`).then(M.deFicha).catch(e => { const g = M.nuevoPorId(p.id); if (g) return g; throw e; });
      if (!x) return error(404, "No se encontró ese partido.");
      const horas = (Date.now() - Date.parse(x.inicio)) / 3600000;
      return ok({ partido: x, equipos: {}, jugadores: {}, curva: null }, x.estado === "FT" ? (horas > 24 ? 86400 : 300) : x.estado === "NS" && horas < 0 ? 120 : 20);
    }
    if (p.action === "previa") {
      const antes = new Date(p.antes || "");
      if (!esEquipo(p.local) || !esEquipo(p.visitante) || isNaN(antes)) return error(400, "Faltan los parámetros 'local', 'visitante' y/o 'antes'.");
      const L = Number(p.local), V = Number(p.visitante), a = antes.toISOString();
      const local = M.ultimos(L, a, 45), visitante = M.ultimos(V, a, 45), h2h = M.ultimos(L, a, 15, V);
      return ok(M.conNombres({ local: local.map(M.paraHistorial), visitante: visitante.map(M.paraHistorial), h2h: h2h.map(M.paraHistorial), plantel_local: [], plantel_visitante: [] }, [...local, ...visitante, ...h2h]), 1800);
    }
    if (p.action === "equipo") {
      if (!esEquipo(p.id)) return error(400, "Falta el parámetro 'id'.");
      const id = Number(p.id), pasados = M.ultimos(id, null, 45);
      // Próximos y en juego: calendario del equipo en ESPN. Si no contesta, sale igual con el historial.
      let nuevos = [];
      try { nuevos = ((await pedir(`${ESPN}/teams/${id - M.BASE}/schedule`)).events || []).map(e => M.deLista({ ...e, season: { type: e.seasonType ? Number(e.seasonType.type) : e.season && e.season.type } })).filter(x => x && x.inicio.slice(0, 10).replace(/-/g, "") > M.ULTIMA); } catch (e) { /* sigue */ }
      const proximos = nuevos.filter(x => x.estado === "NS" && Date.parse(x.inicio) > Date.now() - 5 * 3600000).slice(0, 30), enJuego = nuevos.filter(x => M.enJuego(x.estado));
      return ok(M.conNombres({ pasados: pasados.map(M.paraHistorial), proximos: proximos.map(M.paraHistorial), enJuego, plantel: [], promedios: {} }, [...pasados, ...proximos, ...enJuego]), enJuego.length ? 60 : 600);
    }
    if (p.action === "posiciones") return ok({ grupos: M.posiciones() }, 3600);
    return error(400, "Acción no reconocida.");
  } catch (e) {
    console.error("mlb", p.action, e.message);
    return error(502, "No se pudo conectar con el servicio de estadísticas.");
  }
};

// Un día de ESPN (del este de EE. UU.), ya traducido.
async function diaEspn(f) { return ((await pedir(`${ESPN}/scoreboard?limit=100&dates=${f.replace(/-/g, "")}`)).events || []).map(M.deLista).filter(Boolean); }

async function pedir(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`ESPN ${r.status}`);
  return r.json();
}
function ok(cuerpo, segundos) {
  return { statusCode: 200, headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=0, must-revalidate",
    "Netlify-CDN-Cache-Control": `public, durable, max-age=${segundos}`, "Netlify-Vary": "query=action|fecha|id|local|visitante|antes" }, body: JSON.stringify(cuerpo) };
}
function error(statusCode, mensaje) {
  return { statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify({ error: mensaje }) };
}
exports.interno = { diaEspn };
//PRUEBA
async function comparar(desde, hasta) {
  const dias = []; for (let d = desde; d <= hasta; d = sumarDias(d, 1)) dias.push(d);
  const dif = []; let iguales = 0, espn = 0, hist = 0; const estados = {}, rondas = {};
  await Promise.all(dias.map(async d => {
    const l = await diaEspn(d); l.forEach(x => { estados[x.estado] = (estados[x.estado] || 0) + 1; });
    const E = l.filter(x => x.estado === "FT").map(M.aFila), Q = M.H.partidos.filter(f => f[1].startsWith(d.replace(/-/g, "")));
    espn += E.length; hist += Q.length;
    const usados = new Set();
    E.forEach(f => {
      rondas[f[2]] = (rondas[f[2]] || 0) + 1;
      const c = Q.filter(q => q[3] === f[3] && q[4] === f[4] && !usados.has(q[0])), q = c.find(q => q[5] === f[5] && q[6] === f[6]) || c[0];
      if (!q) return dif.push([d, "no está en historial", f]);
      usados.add(q[0]);
      const malos = ["cl", "cv", "entL", "entV", "hl", "hv", "el", "ev"].filter((_, i) => String(q[5 + i]) !== String(f[5 + i]));
      if (q[2] !== f[2]) malos.push("ronda");
      [13, 14].forEach(i => { if (M.H.abridores[q[i]] !== f[i]) malos.push(`${M.H.abridores[q[i]]}≠${f[i]}`); });
      malos.length ? dif.push([d, malos.join(), f, q]) : iguales++;
    });
    Q.filter(q => !usados.has(q[0])).forEach(q => dif.push([d, "falta en ESPN", q]));
  }));
  return { espn, hist, iguales, estados, rondas, nDif: dif.length, dif: dif.slice(0, 25) };
}
