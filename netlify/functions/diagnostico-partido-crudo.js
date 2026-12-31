// Herramienta de diagnóstico — muestra el JSON CRUDO que devuelve API-Football para un
// partido puntual, en varios endpoints a la vez, SIN el filtrado/recorte que hace el
// resto de la app. Pensada para explorar qué información existe en la API más allá de
// lo que hoy usamos — no para producción.
//
// Uso:
//   ?equipo1=Barracas&equipo2=Argentinos  -> busca el partido EN VIVO entre esos dos
//   ?fixtureId=1493121                    -> si ya tenés el ID, va directo
//
// Desde el 31/12/2026, modo ESPN (prueba para tomar las estadísticas de JUGADOR de fútbol de
// ESPN: API-Football no le cuenta al jugador los tiros bloqueados). No usa la API paga.
//   ?fuente=espn&liga=eng.1&fecha=20261230&equipo=Manchester United
//        -> busca el partido en el scoreboard de ESPN de ese día y devuelve, por jugador,
//           sus estadísticas (y las del equipo). &crudo=1 agrega el summary completo.
//   ?fuente=espn&cobertura=1[&ligas=arg.1,bra.1]
//        -> por cada liga, toma la última fecha jugada de su calendario, abre un partido
//           terminado y cuenta cuántos jugadores traen estadísticas (para saber en qué ligas
//           ESPN tiene datos por jugador).
//   ?fuente=fotmob&fecha=20261227&equipo=Nottingham&jugador=Fernandes
//        -> prueba FotMob SIN saltar ningún bloqueo: muestra qué responden sus direcciones públicas
//           (estado HTTP) y, si la página pública del partido trae sus datos embebidos
//           (__NEXT_DATA__), las estadísticas del jugador. Si FotMob pide su clave propia, se informa y listo.
//   ?fuente=fox&fecha=2026-12-27&equipo=nottingham&jugador=Fernandes
//        -> lo mismo con las páginas públicas de Fox Sports (no usa la clave interna de su web).
//   ?fuente=sofascore&fecha=2026-12-27&equipo=Nottingham&jugador=Bruno Fernandes
//   ?fuente=comparar&fixtureId=1557534&liga=eng.1
//        -> pone lado a lado, jugador por jugador, lo que dicen API-Football y ESPN de un mismo partido
//           (en vivo o terminado): tiros, al arco, goles, asistencias, faltas cometidas/recibidas,
//           amarillas, rojas y atajadas, con el estado/minuto de cada fuente y las diferencias.
//   ?fuente=crudo&host=espn|espnweb|espncore|api&ruta=/apis/...&key=CLAVE
//        -> respuesta cruda de cualquier ruta de ESPN o de API-Football (solo GET), para explorar
//           coberturas sin publicar otro diagnóstico. Pide la clave PROBABLES_KEY.
//        -> pide los datos públicos de SofaScore tal cual (sin claves ni trucos): partidos del día,
//           formaciones con estadísticas por jugador. Si responde con un control antirobots, se informa y listo.

const BASE_URL = "https://v3.football.api-sports.io";

async function llamar(path, headers) {
  try {
    const resp = await fetch(`${BASE_URL}${path}`, { headers });
    return await resp.json();
  } catch (e) {
    return { error: e.message };
  }
}

const ESPN = "https://site.api.espn.com/apis/site/v2/sports/soccer";
const LIGAS_COBERTURA = ["eng.1","eng.2","esp.1","ita.1","ger.1","fra.1","por.1","ned.1","tur.1","sco.1","bel.1",
  "uefa.champions","uefa.europa","conmebol.libertadores","conmebol.sudamericana","arg.1","arg.2","arg.copa","bra.1",
  "bra.2","mex.1","usa.1","col.1","chi.1","uru.1","par.1","ecu.1","per.1","ksa.1"];

async function espnJson(url) {
  try {
    const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
    if (!r.ok) return { error: `HTTP ${r.status}` };
    return await r.json();
  } catch (e) { return { error: e.message }; }
}

function sinAcentos(t) { return String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }

function jugadoresDeSummary(sum) {
  return (sum.rosters || []).map(eq => ({
    equipo: eq.team && eq.team.displayName,
    jugadores: (eq.roster || []).map(j => {
      const st = {};
      (j.stats || []).forEach(x => { st[x.name] = x.value; });
      return {
        nombre: j.athlete && j.athlete.displayName, id: j.athlete && j.athlete.id,
        titular: !!j.starter, entro: !!j.subbedIn, salio: !!j.subbedOut,
        posicion: j.position && j.position.abbreviation, stats: st
      };
    })
  }));
}

function equiposDeSummary(sum) {
  return ((sum.boxscore && sum.boxscore.teams) || []).map(t => {
    const st = {};
    (t.statistics || []).forEach(x => { st[x.name] = x.displayValue; });
    return { equipo: t.team && t.team.displayName, stats: st };
  });
}

const UA = { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1", "Accept-Language": "es-AR,es;q=0.9,en;q=0.8" };

async function pedirTexto(url) {
  try {
    const r = await fetch(url, { headers: UA, redirect: "follow" });
    const t = await r.text();
    return { url, estado: r.status, urlFinal: r.url, largo: t.length, texto: t };
  } catch (e) { return { url, error: e.message }; }
}
function resumen(x) { const { texto, ...resto } = x; return { ...resto, inicio: texto ? texto.slice(0, 300) : undefined }; }

// Busca en un JSON cualquiera los objetos cuyo nombre contiene el texto buscado.
function buscarObjetos(obj, buscado, out = [], ruta = "") {
  if (!obj || typeof obj !== "object" || out.length >= 6) return out;
  const nombre = obj.name && (typeof obj.name === "string" ? obj.name : obj.name.fullName || obj.name.lastName);
  if (typeof nombre === "string" && sinAcentos(nombre).includes(buscado)) {
    const txt = JSON.stringify(obj);
    if (txt.length > 200) out.push({ ruta, dato: txt.length > 6000 ? txt.slice(0, 6000) + "…" : JSON.parse(txt) });
  }
  for (const k of Object.keys(obj)) buscarObjetos(obj[k], buscado, out, ruta + "." + k);
  return out;
}
function nextData(html) {
  const m = /<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html || "");
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch (e) { return null; }
}
function fragmentos(html, buscado, n = 4) {
  const t = sinAcentos(html || ""), out = [];
  let i = t.indexOf(buscado);
  while (i >= 0 && out.length < n) { out.push(html.slice(Math.max(0, i - 300), i + 900)); i = t.indexOf(buscado, i + 900); }
  return out;
}

async function modoFotmob(p) {
  const fecha = p.fecha || "", equipo = sinAcentos(p.equipo || ""), jugador = sinAcentos(p.jugador || "");
  const pruebas = {};
  // 1) Direcciones de datos públicas, tal cual, sin encabezados especiales.
  const listas = [`https://www.fotmob.com/api/data/matches?date=${fecha}`, `https://www.fotmob.com/api/matches?date=${fecha}`];
  let partido = null;
  for (const u of listas) {
    const r = await pedirTexto(u);
    pruebas[u] = resumen(r);
    if (r.estado === 200 && !partido) {
      try {
        const j = JSON.parse(r.texto);
        for (const lg of j.leagues || []) for (const m of lg.matches || []) {
          const nom = sinAcentos(`${m.home && m.home.name} ${m.away && m.away.name}`);
          if (equipo && nom.includes(equipo)) partido = { id: m.id, nombre: `${m.home.name} vs ${m.away.name}`, liga: lg.name, pageUrl: m.pageUrl };
        }
      } catch (e) {}
    }
  }
  const id = p.matchId || (partido && partido.id);
  if (id) {
    const u = `https://www.fotmob.com/api/data/matchDetails?matchId=${id}`;
    const r = await pedirTexto(u);
    pruebas[u] = resumen(r);
    if (r.estado === 200 && jugador) { try { pruebas.jugadorEnApi = buscarObjetos(JSON.parse(r.texto), jugador); } catch (e) {} }
  }
  // 2) Página pública del partido: datos embebidos.
  const pagina = p.url || (partido && partido.pageUrl ? `https://www.fotmob.com${partido.pageUrl}` : (id ? `https://www.fotmob.com/match/${id}` : null));
  if (pagina) {
    const r = await pedirTexto(pagina);
    const nd = nextData(r.texto);
    pruebas.pagina = { ...resumen(r), traeNextData: !!nd };
    if (nd && jugador) pruebas.jugadorEnPagina = buscarObjetos(nd, jugador);
  }
  return { modo: "fotmob", partido, pruebas };
}

// Nuxt guarda los datos de la página en <script id="__NUXT_DATA__"> como un arreglo donde cada
// valor apunta por índice a otros (formato "devalue"). Esto lo reconstruye a un objeto normal.
function nuxtData(html) {
  const m = /<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html || "");
  if (!m) return null;
  let arr; try { arr = JSON.parse(m[1]); } catch (e) { return null; }
  const memo = new Map();
  const res = (i, prof = 0) => {
    if (typeof i !== "number" || i < 0 || i >= arr.length) return i;
    if (memo.has(i)) return memo.get(i);
    if (prof > 400) return null;
    const v = arr[i];
    if (v === null || typeof v !== "object") { memo.set(i, v); return v; }
    if (Array.isArray(v)) {
      if (typeof v[0] === "string" && ["Reactive", "ShallowReactive", "Ref", "ShallowRef", "EmptyRef", "EmptyShallowRef", "NuxtError"].includes(v[0])) {
        const r = v.length > 1 ? res(v[1], prof + 1) : null; memo.set(i, r); return r;
      }
      if (v[0] === "Set" || v[0] === "Map" || v[0] === "Date" || v[0] === "null") { memo.set(i, null); return null; }
      const out = []; memo.set(i, out);
      v.forEach(x => out.push(res(x, prof + 1)));
      return out;
    }
    const out = {}; memo.set(i, out);
    for (const k of Object.keys(v)) out[k] = res(v[k], prof + 1);
    return out;
  };
  try { return res(0); } catch (e) { return { error: e.message }; }
}

// Junta las "filas" (arreglos u objetos chicos) que mencionan al jugador, con algo de contexto.
function filasConJugador(obj, buscado, out = [], visto = new Set(), padre = null) {
  if (!obj || typeof obj !== "object" || visto.has(obj) || out.length >= 10) return out;
  visto.add(obj);
  const valores = Array.isArray(obj) ? obj : Object.values(obj);
  const loNombra = valores.some(v => typeof v === "string" && sinAcentos(v) === buscado) ||
    valores.some(v => v && typeof v === "object" && !Array.isArray(v) && typeof v.text === "string" && sinAcentos(v.text) === buscado);
  if (loNombra) {
    let txt; try { txt = JSON.stringify(padre && JSON.stringify(padre).length < 4000 ? padre : obj); } catch (e) { txt = ""; }
    out.push(txt.length > 3000 ? txt.slice(0, 3000) + "…" : txt);
  }
  for (const v of valores) filasConJugador(v, buscado, out, visto, obj);
  return out;
}

// Busca tablas con encabezados (boxscore) y devuelve los encabezados y la fila del jugador.
function tablasConJugador(obj, buscado, out = [], visto = new Set()) {
  if (!obj || typeof obj !== "object" || visto.has(obj) || out.length >= 6) return out;
  visto.add(obj);
  const txt = (() => { try { return JSON.stringify(obj); } catch (e) { return ""; } })();
  if (!Array.isArray(obj) && (obj.headers || obj.header || obj.columns) && (obj.rows || obj.data) && sinAcentos(txt).includes(buscado) && txt.length < 60000) {
    const filas = (obj.rows || obj.data || []);
    const fila = Array.isArray(filas) ? filas.find(f => sinAcentos(JSON.stringify(f)).includes(buscado)) : null;
    out.push({ titulo: obj.title || obj.name || null, encabezados: obj.headers || obj.header || obj.columns, fila });
  }
  for (const v of (Array.isArray(obj) ? obj : Object.values(obj))) tablasConJugador(v, buscado, out, visto);
  return out;
}

async function modoFox(p) {
  const equipo = sinAcentos(p.equipo || "").replace(/ /g, "-"), jugador = sinAcentos(p.jugador || "");
  const pruebas = {};
  let link = p.url || null;
  if (!link) {
    const u = `https://www.foxsports.com/scores/soccer?date=${p.fecha || ""}`;
    const r = await pedirTexto(u);
    pruebas.lista = resumen(r);
    const links = [...new Set(((r.texto || "").match(/\/soccer\/[a-z0-9\-\/]+-game-[a-z0-9\-]+/gi) || []))];
    pruebas.linksEncontrados = links.slice(0, 20);
    link = links.find(l => l.toLowerCase().includes(equipo));
    if (link) link = `https://www.foxsports.com${link}?tab=boxscore`;
  }
  if (link) {
    const r = await pedirTexto(link);
    pruebas.partido = resumen(r);
    if (jugador) pruebas.fragmentosJugador = fragmentos(r.texto, jugador);
    const nd = nextData(r.texto);
    if (nd && jugador) pruebas.jugadorEnDatos = buscarObjetos(nd, jugador);
    const nx = nuxtData(r.texto);
    pruebas.traeNuxtData = !!nx;
    if (nx && jugador) {
      delete pruebas.fragmentosJugador;
      pruebas.tablasConJugador = tablasConJugador(nx, jugador);
      pruebas.filasConJugador = filasConJugador(nx, jugador);
    }
  }
  return { modo: "fox", link, pruebas };
}

async function modoSofascore(p) {
  const equipo = sinAcentos(p.equipo || ""), jugador = sinAcentos(p.jugador || "");
  const pruebas = {};
  let ev = null;
  for (const base of ["https://api.sofascore.com/api/v1", "https://www.sofascore.com/api/v1"]) {
    const u = `${base}/sport/football/scheduled-events/${p.fecha || ""}`;
    const r = await pedirTexto(u);
    pruebas[u] = resumen(r);
    if (r.estado === 200) {
      try {
        const j = JSON.parse(r.texto);
        pruebas[u].partidosDelDia = (j.events || []).length;
        ev = (j.events || []).find(e => sinAcentos(`${e.homeTeam && e.homeTeam.name} ${e.awayTeam && e.awayTeam.name}`).includes(equipo));
        if (ev) { ev = { id: ev.id, nombre: `${ev.homeTeam.name} vs ${ev.awayTeam.name}`, liga: ev.tournament && ev.tournament.name, base }; break; }
      } catch (e) {}
    }
  }
  if (ev) {
    const u = `${ev.base}/event/${ev.id}/lineups`;
    const r = await pedirTexto(u);
    pruebas.lineups = resumen(r);
    if (r.estado === 200) {
      try {
        const j = JSON.parse(r.texto);
        const todos = [...((j.home || {}).players || []), ...((j.away || {}).players || [])];
        pruebas.jugadores = todos.length;
        pruebas.conEstadisticas = todos.filter(x => x.statistics && Object.keys(x.statistics).length > 1).length;
        const x = todos.find(x => jugador && sinAcentos(x.player && x.player.name).includes(jugador));
        pruebas.jugador = x ? { nombre: x.player.name, suplente: x.substitute, estadisticas: x.statistics } : null;
      } catch (e) { pruebas.errorLineups = e.message; }
    }
  }
  return { modo: "sofascore", partido: ev, pruebas };
}

const HOSTS_CRUDO = { espn: "https://site.api.espn.com", espnweb: "https://site.web.api.espn.com", espncore: "https://sports.core.api.espn.com" };

async function modoCrudo(p) {
  if (!process.env.PROBABLES_KEY || p.key !== process.env.PROBABLES_KEY) return { error: "Clave incorrecta" };
  const ruta = p.ruta || "";
  if (!ruta.startsWith("/")) return { error: "ruta tiene que empezar con /" };
  if (p.host === "api") {
    const r = await fetch(`${BASE_URL}${ruta}`, { headers: { "x-apisports-key": process.env.API_FOOTBALL_KEY } });
    return { estado: r.status, datos: await r.json().catch(() => null) };
  }
  const base = HOSTS_CRUDO[p.host || "espn"];
  if (!base) return { error: "host desconocido" };
  const r = await fetch(`${base}${ruta}`, { headers: { "User-Agent": "Mozilla/5.0" } });
  const t = await r.text();
  let datos; try { datos = JSON.parse(t); } catch (e) { datos = t.slice(0, 5000); }
  return { estado: r.status, datos };
}

const PALABRAS_SOBRAN = new Set(["fc", "cf", "sc", "ac", "afc", "club", "de", "the", "cd", "ca", "sd", "ud", "fk", "sk", "united", "city"]);
function tokens(nombre) { return sinAcentos(nombre).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(t => t && !PALABRAS_SOBRAN.has(t)); }
function parecido(a, b) {
  const ta = tokens(a), tb = tokens(b);
  if (!ta.length || !tb.length) return sinAcentos(a) === sinAcentos(b) ? 1 : 0;
  const comunes = ta.filter(t => tb.some(u => u === t || (t.length > 3 && u.startsWith(t)) || (u.length > 3 && t.startsWith(u)))).length;
  return comunes / Math.min(ta.length, tb.length);
}
function mismoJugador(nApi, nEspn) {
  const a = sinAcentos(nApi).replace(/\./g, " ").split(/\s+/).filter(Boolean);
  const e = sinAcentos(nEspn).split(/\s+/).filter(Boolean);
  if (!a.length || !e.length) return 0;
  if (a.join(" ") === e.join(" ")) return 3;
  const apA = a[a.length - 1], apE = e[e.length - 1];
  if (apA === apE) return (a[0][0] === e[0][0]) ? 2 : 1;
  if (e.includes(apA) || a.includes(apE)) return 1;
  return 0;
}

const MERCADOS_CMP = [
  ["tiros", s => s.shots && s.shots.total, "totalShots"],
  ["alArco", s => s.shots && s.shots.on, "shotsOnTarget"],
  ["goles", s => s.goals && s.goals.total, "totalGoals"],
  ["asist", s => s.goals && s.goals.assists, "goalAssists"],
  ["faltasCom", s => s.fouls && s.fouls.committed, "foulsCommitted"],
  ["faltasRec", s => s.fouls && s.fouls.drawn, "foulsSuffered"],
  ["amarillas", s => s.cards && s.cards.yellow, "yellowCards"],
  ["rojas", s => s.cards && s.cards.red, "redCards"],
  ["atajadas", s => s.goals && s.goals.saves, "saves"]
];

async function modoComparar(p) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  const headers = { "x-apisports-key": API_KEY };
  const fid = p.fixtureId;
  if (!fid) return { error: "Pasá fixtureId= (de API-Football) y liga= (slug de ESPN, ej. eng.1)." };
  const [fx, pl] = await Promise.all([llamar(`/fixtures?id=${fid}`, headers), llamar(`/fixtures/players?fixture=${fid}`, headers)]);
  const f = (fx.response || [])[0];
  if (!f) return { error: "API-Football no devolvió el partido", fx };
  const liga = p.liga;
  const fechaUtc = new Date(f.fixture.date);
  const fechas = [-1, 0, 1].map(d => new Date(fechaUtc.getTime() + d * 864e5).toISOString().slice(0, 10).replace(/-/g, ""));
  let ev = null, mejor = 0;
  for (const d of fechas) {
    const sb = await espnJson(`${ESPN}/${liga}/scoreboard?dates=${d}`);
    for (const e of sb.events || []) {
      const comp = (e.competitions || [])[0] || {};
      const h = (comp.competitors || []).find(c => c.homeAway === "home"), a = (comp.competitors || []).find(c => c.homeAway === "away");
      if (!h || !a) continue;
      const sc = parecido(f.teams.home.name, h.team.displayName) + parecido(f.teams.away.name, a.team.displayName);
      if (sc > mejor) { mejor = sc; ev = e; }
    }
    if (mejor >= 2) break;
  }
  if (!ev || mejor < 1) return { error: "No encontré el partido en ESPN", liga, fechas, api: `${f.teams.home.name} vs ${f.teams.away.name}` };
  const sum = await espnJson(`${ESPN}/${liga}/summary?event=${ev.id}`);
  const espnEquipos = jugadoresDeSummary(sum);
  const filas = [], diferencias = [], totales = {};
  for (const g of pl.response || []) {
    const eqEspn = espnEquipos.slice().sort((x, y) => parecido(g.team.name, y.equipo) - parecido(g.team.name, x.equipo))[0];
    const usados = new Set();
    const tot = { api: {}, espn: {} };
    for (const j of g.players || []) {
      const st = (j.statistics || [])[0] || {};
      const jugo = st.games && st.games.minutes;
      let cand = null, pt = 0;
      for (const je of (eqEspn && eqEspn.jugadores) || []) {
        if (usados.has(je.id)) continue;
        const m = mismoJugador(j.player.name, je.nombre);
        if (m > pt) { pt = m; cand = je; }
      }
      if (cand) usados.add(cand.id);
      if (!jugo && !(cand && (cand.titular || cand.entro))) continue;
      const fila = { jugador: j.player.name, espnNombre: cand ? cand.nombre : null, minutosApi: jugo || 0 };
      for (const [k, fa, ke] of MERCADOS_CMP) {
        const va = fa(st), ve = cand ? cand.stats[ke] : undefined;
        fila[k] = `${va == null ? "-" : va} / ${ve == null ? "-" : ve}`;
        tot.api[k] = (tot.api[k] || 0) + (Number(va) || 0);
        tot.espn[k] = (tot.espn[k] || 0) + (Number(ve) || 0);
        if ((Number(va) || 0) !== (Number(ve) || 0)) diferencias.push(`${j.player.name}: ${k} API ${va == null ? "-" : va} vs ESPN ${ve == null ? "-" : ve}`);
      }
      filas.push(fila);
    }
    const sinPar = ((eqEspn && eqEspn.jugadores) || []).filter(je => !usados.has(je.id) && (je.titular || je.entro)).map(je => je.nombre);
    totales[g.team.name] = { ...tot, espnSinEmparejar: sinPar };
  }
  const comp = (ev.competitions || [])[0] || {};
  const st = (sum.header && sum.header.competitions && sum.header.competitions[0] && sum.header.competitions[0].status) || comp.status || ev.status || {};
  return {
    modo: "comparar", hora: new Date().toISOString(),
    partido: `${f.teams.home.name} vs ${f.teams.away.name}`, espnPartido: ev.name, espnEventId: ev.id,
    estadoApi: `${f.fixture.status.short} ${f.fixture.status.elapsed || ""}'`, marcadorApi: `${f.goals.home}-${f.goals.away}`,
    estadoEspn: `${st.type && st.type.name} ${st.displayClock || ""}`,
    nota: "Cada valor es API / ESPN",
    totales, diferencias, filas
  };
}

async function modoEspn(p) {
  if (p.cobertura) {
    const ligas = p.ligas ? p.ligas.split(",") : LIGAS_COBERTURA;
    const hoy = new Date().toISOString().slice(0, 10);
    const out = await Promise.all(ligas.map(async liga => {
      const base = await espnJson(`${ESPN}/${liga}/scoreboard`);
      if (base.error) return { liga, error: base.error };
      const cal = ((base.leagues || [])[0] || {}).calendar || [];
      const fechas = cal.map(c => (typeof c === "string" ? c : c.startDate || "").slice(0, 10)).filter(f => f && f <= hoy).sort();
      let eventos = (base.events || []).filter(e => e.status && e.status.type && e.status.type.completed);
      let fechaUsada = "actual";
      for (let i = fechas.length - 1; i >= 0 && !eventos.length && i >= fechas.length - 4; i--) {
        const sb = await espnJson(`${ESPN}/${liga}/scoreboard?dates=${fechas[i].replace(/-/g, "")}`);
        eventos = (sb.events || []).filter(e => e.status && e.status.type && e.status.type.completed);
        fechaUsada = fechas[i];
      }
      if (!eventos.length) return { liga, nombre: ((base.leagues || [])[0] || {}).name, sinPartidosTerminados: true };
      const ev = eventos[0];
      const sum = await espnJson(`${ESPN}/${liga}/summary?event=${ev.id}`);
      const js = jugadoresDeSummary(sum);
      const todos = js.flatMap(e => e.jugadores);
      const conStats = todos.filter(j => Object.keys(j.stats).length && ("totalShots" in j.stats || "totalGoals" in j.stats));
      const ejemplo = conStats.find(j => j.titular) || conStats[0] || null;
      return {
        liga, nombre: ((base.leagues || [])[0] || {}).name, fecha: fechaUsada, partido: ev.name,
        jugadores: todos.length, jugadoresConStats: conStats.length,
        statsDisponibles: ejemplo ? Object.keys(ejemplo.stats) : [], ejemplo
      };
    }));
    return { modo: "cobertura", ligas: out };
  }

  const liga = p.liga || "eng.1";
  if (!p.fecha || !p.equipo) return { error: "Pasá liga=, fecha=AAAAMMDD y equipo= (o cobertura=1)." };
  const fechas = p.fecha.split(",");
  let ev = null;
  const buscado = sinAcentos(p.equipo);
  for (const f of fechas) {
    const sb = await espnJson(`${ESPN}/${liga}/scoreboard?dates=${f}`);
    ev = (sb.events || []).find(e => sinAcentos(e.name).includes(buscado));
    if (ev) break;
  }
  if (!ev) return { error: "no_encontrado", liga, fechas };
  const sum = await espnJson(`${ESPN}/${liga}/summary?event=${ev.id}`);
  const salida = {
    modo: "partido", liga, eventId: ev.id, partido: ev.name, estado: ev.status && ev.status.type && ev.status.type.name,
    equipos: equiposDeSummary(sum), jugadores: jugadoresDeSummary(sum)
  };
  if (p.crudo) salida.crudo = sum;
  return salida;
}

exports.handler = async function (event) {
  const pEspn = event.queryStringParameters || {};
  if (["espn", "fotmob", "fox", "sofascore", "comparar", "crudo"].includes(pEspn.fuente)) {
    const r = pEspn.fuente === "espn" ? await modoEspn(pEspn) : pEspn.fuente === "comparar" ? await modoComparar(pEspn) :
      pEspn.fuente === "crudo" ? await modoCrudo(pEspn) : pEspn.fuente === "fotmob" ? await modoFotmob(pEspn) :
      pEspn.fuente === "sofascore" ? await modoSofascore(pEspn) : await modoFox(pEspn);
    return { statusCode: 200, headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(r, null, 2) };
  }
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return { statusCode: 500, body: JSON.stringify({ error: "Falta API_FOOTBALL_KEY." }) };
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};

  let fixtureId = p.fixtureId;
  let fixtureEncontrado = null;

  if (!fixtureId) {
    if (!p.equipo1 || !p.equipo2) {
      return { statusCode: 400, body: JSON.stringify({ error: "Pasá fixtureId=X, o equipo1=Nombre&equipo2=Nombre para buscarlo entre los partidos en vivo ahora mismo." }) };
    }
    const enVivo = await llamar("/fixtures?live=all", headers);
    const e1 = p.equipo1.toLowerCase(), e2 = p.equipo2.toLowerCase();
    const match = (enVivo.response || []).find(f => {
      const home = f.teams.home.name.toLowerCase(), away = f.teams.away.name.toLowerCase();
      return (home.includes(e1) && away.includes(e2)) || (home.includes(e2) && away.includes(e1));
    });
    if (!match) {
      return {
        statusCode: 200,
        body: JSON.stringify({
          error: "no_encontrado",
          message: "No encontré ese partido entre los que están en vivo ahora mismo.",
          partidos_en_vivo_ahora: (enVivo.response || []).map(f => ({ fixtureId: f.fixture.id, equipos: `${f.teams.home.name} vs ${f.teams.away.name}`, estado: f.fixture.status.short }))
        })
      };
    }
    fixtureId = match.fixture.id;
    fixtureEncontrado = match;
  }

  // Llamamos a los endpoints relevantes para un partido puntual EN PARALELO, cada uno
  // devuelto tal cual vino de la API — sin tocar nada.
  const [fixture, estadisticas, jugadores, eventos, alineaciones, predicciones] = await Promise.all([
    llamar(`/fixtures?id=${fixtureId}`, headers),
    llamar(`/fixtures/statistics?fixture=${fixtureId}`, headers),
    // Endpoint DEDICADO de estadísticas por jugador — separado del bulk /fixtures?ids= que
    // usa la app (action=stats-multi). Se agrega para comparar si tiene datos que al bulk
    // le faltaron para algún jugador puntual.
    llamar(`/fixtures/players?fixture=${fixtureId}`, headers),
    llamar(`/fixtures/events?fixture=${fixtureId}`, headers),
    llamar(`/fixtures/lineups?fixture=${fixtureId}`, headers),
    llamar(`/predictions?fixture=${fixtureId}`, headers)
  ]);

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      fixtureId,
      encontrado_por_busqueda: fixtureEncontrado ? `${fixtureEncontrado.teams.home.name} vs ${fixtureEncontrado.teams.away.name}` : null,
      crudo: {
        "/fixtures?id=": fixture,
        "/fixtures/statistics?fixture=": estadisticas,
        "/fixtures/players?fixture=": jugadores,
        "/fixtures/events?fixture=": eventos,
        "/fixtures/lineups?fixture=": alineaciones,
        "/predictions?fixture=": predicciones
      }
    }, null, 2)
  };
};
