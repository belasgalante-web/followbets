// Datos de NBA para FollowBets. No usa API-Football ni ninguna clave secreta:
//   - En vivo (lista del día, ficha de partido, posiciones): ESPN, fuente pública no oficial.
//   - Historial desde 2009-10 (H2H, Líneas, Resultados, Jugadores): proyecto propio de Supabase
//     "followbets-datos". Se lee con la clave publicable, que solo puede ejecutar las
//     funciones nba_previa, nba_equipo, nba_jugador y nba_buscar (solo lectura); las tablas están cerradas.
// Los ids de partido, equipo y jugador son los mismos en las dos fuentes.
//
// Uso:
//   ?action=dia&fecha=2026-12-23                          partidos de ese día (hora argentina)
//   ?action=partido&id=401910171                          marcador, planillas y curva de diferencia
//   ?action=previa&local=9&visitante=6&antes=2026-12-23T03:30:00Z
//   ?action=posiciones
//   ?action=equipo&id=9                                   partidos, próximos, plantel y promedios
//   ?action=jugador&id=3945274                            últimos partidos y temporadas de un jugador
//   ?action=buscar&texto=doncic                           jugadores de la temporada
//
// Copia compartida: las respuestas se guardan en el CDN de Netlify por unos segundos, así que
// muchos teléfonos mirando a la vez cuestan un solo pedido a ESPN. Por eso el frontend NO agrega
// "&_=Date.now()" a estas URLs.

const { hoyArgentina, sumarDias, diaArgentina, partidoDeLista, partidoDeFicha, posiciones, enJuego } = require("./lib/nba-comun");

const ESPN = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba";
const ESPN_TABLA = "https://site.api.espn.com/apis/v2/sports/basketball/nba/standings?level=2";
const SUPABASE = "https://ruavohbwvrcxhqpdalmw.supabase.co";
const SUPABASE_PUBLICABLE = "sb_publishable_zVqglmwbE7dA-eYQIICNkA_ADXyjJGf";

exports.handler = async function (event) {
  const p = event.queryStringParameters || {};
  try {
    if (p.action === "dia") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(p.fecha || "")) return error(400, "Falta el parámetro 'fecha' (AAAA-MM-DD).");
      // ESPN agrupa por día del este de EE. UU.: un partido de las 00:30 de acá figura el día anterior.
      const dias = await Promise.all([sumarDias(p.fecha, -1), p.fecha].map(f => pedir(`${ESPN}/scoreboard?limit=100&dates=${f.replace(/-/g, "")}`)));
      const porId = new Map();
      dias.forEach(d => (d.events || []).forEach(e => { const x = partidoDeLista(e); if (x) porId.set(x.id, x); }));
      const partidos = [...porId.values()].filter(x => diaArgentina(x.inicio) === p.fecha).sort((a, b) => a.inicio.localeCompare(b.inicio));
      const activo = partidos.some(x => enJuego(x.estado) || (x.estado === "NS" && Date.parse(x.inicio) < Date.now() + 10 * 60000));
      return ok({ partidos }, activo ? 20 : p.fecha >= hoyArgentina() ? 300 : 1800);
    }

    if (p.action === "partido") {
      if (!/^\d{1,12}$/.test(p.id || "")) return error(400, "Falta el parámetro 'id'.");
      const x = partidoDeFicha(await pedir(`${ESPN}/summary?event=${p.id}`));
      if (!x) return error(404, "No se encontró ese partido.");
      const horas = (Date.now() - Date.parse(x.partido.inicio)) / 3600000;
      return ok(x, x.partido.estado === "FT" ? (horas > 24 ? 86400 : 300) : x.partido.estado === "NS" && horas < 0 ? 120 : 20);
    }

    if (p.action === "previa") {
      const antes = new Date(p.antes || "");
      if (!/^\d{1,3}$/.test(p.local || "") || !/^\d{1,3}$/.test(p.visitante || "") || isNaN(antes)) {
        return error(400, "Faltan los parámetros 'local', 'visitante' y/o 'antes'.");
      }
      return ok(await consultar("nba_previa", { p_local: Number(p.local), p_visitante: Number(p.visitante), p_antes: antes.toISOString() }), 1800);
    }

    if (p.action === "posiciones") return ok({ grupos: posiciones(await pedir(ESPN_TABLA)) }, 300);

    if (p.action === "equipo") {
      const id = Number(p.id);
      if (!/^\d{1,2}$/.test(p.id || "") || id < 1 || id > 30) return error(400, "Falta el parámetro 'id'.");
      const [d, recientes] = await Promise.all([consultar("nba_equipo", { p_equipo: id }), partidosRecientes(id)]);
      sumarRecientes(d, recientes);
      return ok(d, d.enJuego.length ? 60 : 600);
    }

    if (p.action === "jugador") {
      if (!/^\d{1,9}$/.test(p.id || "")) return error(400, "Falta el parámetro 'id'.");
      const d = await consultar("nba_jugador", { p_jugador: Number(p.id) });
      if (!d || !d.jugador) return error(404, "No se encontró ese jugador.");
      await sumarPartidoReciente(d);
      return ok(d, 900);
    }

    if (p.action === "buscar") {
      const texto = String(p.texto || "").trim().slice(0, 40);
      if (texto.length < 3) return error(400, "Escribí al menos 3 letras.");
      return ok({ jugadores: await consultar("nba_buscar", { p_texto: texto }) }, 3600);
    }

    return error(400, "Acción no reconocida.");
  } catch (e) {
    console.error("nba", p.action, e.message);
    return error(502, "No se pudo conectar con el servicio de estadísticas.");
  }
};

async function consultar(funcion, parametros) {
  const r = await fetch(`${SUPABASE}/rest/v1/rpc/${funcion}`, {
    method: "POST", signal: AbortSignal.timeout(8000),
    headers: { apikey: SUPABASE_PUBLICABLE, "Content-Type": "application/json" },
    body: JSON.stringify(parametros)
  });
  if (!r.ok) throw new Error(`Supabase ${r.status}`);
  return r.json();
}

// El historial se carga a la mañana: los partidos de anoche y los que se están jugando se leen de
// ESPN. Si ESPN no contesta, la ficha sale igual con lo que hay en el historial.
async function partidosRecientes(equipo) {
  try {
    const hoy = hoyArgentina();
    const dias = await Promise.all([sumarDias(hoy, -1), hoy].map(f => pedir(`${ESPN}/scoreboard?limit=100&dates=${f.replace(/-/g, "")}`)));
    return dias.flatMap(d => (d.events || []).map(partidoDeLista)).filter(x => x && (x.local.id === equipo || x.visitante.id === equipo));
  } catch (e) { return []; }
}
function sumarRecientes(d, recientes) {
  d.enJuego = recientes.filter(x => enJuego(x.estado));
  const fuera = new Set(recientes.filter(x => x.estado !== "NS").map(x => x.id));
  d.proximos = d.proximos.filter(x => !fuera.has(String(x.id)));
  const conocidos = new Set(d.pasados.map(x => String(x.id)));
  recientes.filter(x => x.estado === "FT" && !conocidos.has(x.id)).forEach(x =>
    d.pasados.push({ id: Number(x.id), inicio: x.inicio, tipo: null, local: x.local.id, visitante: x.visitante.id, pl: x.pl, pv: x.pv, est: null, periodos: null }));
  d.pasados.sort((a, b) => Date.parse(b.inicio) - Date.parse(a.inicio));
}

// Partido de anoche que todavía no está en el historial: se toma de la planilla de ESPN.
async function sumarPartidoReciente(d) {
  const equipo = d.jugador.equipo, conocidos = new Set(d.partidos.map(x => String(x.id)));
  if (!equipo) return;
  const faltan = (await partidosRecientes(equipo)).filter(x => x.estado === "FT" && !conocidos.has(x.id));
  await Promise.all(faltan.map(async x => {
    try {
      const f = partidoDeFicha(await pedir(`${ESPN}/summary?event=${x.id}`));
      const j = ((f && f.jugadores[equipo]) || []).find(y => String(y.id) === String(d.jugador.id));
      if (!j || !(j.min > 0)) return;
      const { min, pts, reb, ast, rob, tap, per, t3, t3i, tc, tci, tl, tli } = j;
      d.partidos.push({ id: Number(x.id), inicio: x.inicio, temp: d.temporada, tipo: null, eq: equipo, local: x.local.id, visitante: x.visitante.id, pl: x.pl, pv: x.pv,
        min, pts, reb, ast, rob, tap, per, t3, t3i, tc, tci, tl, tli });
    } catch (e) { /* queda para la carga de la mañana */ }
  }));
  d.partidos.sort((a, b) => Date.parse(b.inicio) - Date.parse(a.inicio));
}

async function pedir(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error(`ESPN ${r.status}`);
  return r.json();
}

function ok(cuerpo, segundos) {
  return {
    statusCode: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=0, must-revalidate",
      "Netlify-CDN-Cache-Control": `public, durable, max-age=${segundos}`,
      "Netlify-Vary": "query=action|fecha|id|local|visitante|antes|texto"
    },
    body: JSON.stringify(cuerpo)
  };
}

function error(statusCode, mensaje) {
  return { statusCode, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify({ error: mensaje }) };
}
