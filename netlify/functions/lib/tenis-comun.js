// Tenis (ATP y WTA, singles): traducción de ESPN, historial propio (blobs "tenis") y consultas, con la
// misma forma que usan las demás ligas del frontend. Sin red: se puede probar solo.
//
// Los "equipos" son los jugadores. Ids: 6.000.000.000 + id de ESPN (jugadores y partidos).
// pl/pv = sets ganados; cuartosLocal/cuartosVisitante = games de cada set; tb = tie-breaks [set, local, visitante].
// Blobs: a:{AAAA} = {hasta, torneos:{id:nombre}, jugadores:{id:[nombre, corto, bandera, país, 1 si es WTA]}, partidos:[filas]}
const BASE = 6000000000, DESDE = "2020-01-01";
const RONDAS = { "Round 1": "1ª ronda", "Round 2": "2ª ronda", "Round 3": "3ª ronda", "Round 4": "4ª ronda", "Quarterfinal": "Cuartos de final", "Semifinal": "Semifinal", "Final": "Final",
  "Qualifying 1st Round": "Clasificación", "Qualifying 2nd Round": "Clasificación", "Qualifying Final": "Clasificación", "Round Robin": "Fase de grupos" };
const traducirRonda = r => !r ? null : RONDAS[r] || (/qualif/i.test(r) ? "Clasificación" : /robin|group/i.test(r) ? "Fase de grupos" : /third|bronze/i.test(r) ? "Tercer puesto" : r);
const nombreTorneo = n => String(n || "").replace(/\s+(presented|powered)?\s*by\s.+$/i, "").trim();
const num = v => (v === null || v === undefined || v === "" || isNaN(Number(v))) ? 0 : Number(v);
const banderaUrl = b => b ? `https://a.espncdn.com/i/teamlogos/countries/500/${b}.png` : null;
const jugador = (id, j) => ({ id: BASE + Number(id), nombre: j[0], corto: j[1], abr: "", logo: banderaUrl(j[2]), pais: j[3] || null, color: null });
const liga = (torneo, wta) => ({ id: wta ? "wta" : "atp", nombre: `${torneo} · ${wta ? "WTA" : "ATP"}`, pais: "", flag: null });

// Un torneo de ESPN → sus partidos de singles con los dos jugadores definidos.
function deEvento(e) {
  const out = [], torneo = nombreTorneo(e.name);
  (e.groupings || []).filter(g => /singles/.test(g.grouping.slug)).forEach(g => {
    const wta = /^womens/.test(g.grouping.slug);
    (g.competitions || []).forEach(c => {
      const lado = (h, i) => c.competitors.find(x => x.homeAway === h) || c.competitors[i];
      if (!c.competitors || c.competitors.length !== 2) return;
      const l = lado("home", 1), v = lado("away", 0);
      if (l === v || [l, v].some(x => !(Number(x.id) > 0) || !x.athlete || /^(TBD|Bye)$/i.test(x.athlete.displayName || "TBD"))) return;
      const dato = x => { const f = x.athlete.flag || {}, m = /\/(\w+)\.png/.exec(f.href || ""); return [x.athlete.displayName, x.athlete.shortName || x.athlete.displayName, m ? m[1] : null, f.alt || null, wta ? 1 : 0]; };
      const t = (c.status && c.status.type) || {}, crudo = c.round && c.round.displayName, ronda = traducirRonda(crudo);
      const cinco = !wta && !!e.major && !/olympic/i.test(torneo) && ronda !== "Clasificación";
      let sl = (l.linescores || []).map(s => num(s.value)), sv = (v.linescores || []).map(s => num(s.value));
      const tb = []; (l.linescores || []).forEach((s, i) => { const o = (v.linescores || [])[i]; if (s.tiebreak !== undefined && o && o.tiebreak !== undefined) tb.push([i, num(s.tiebreak), num(o.tiebreak)]); });
      let estado = "NS", texto = null, retiro = false, pl = null, pv = null;
      const ganados = x => (x.linescores || []).filter(s => s.winner).length;
      if (/WALKOVER|CANCEL|ABANDON/.test(t.name)) [estado, texto] = ["CANC", "No se jugó"];
      else if (/POSTPONED/.test(t.name)) [estado, texto] = ["PST", "Postergado"];
      else if (t.state === "post" && t.completed) {
        estado = "FT"; retiro = /RETIRED|DEFAULT|FORFEIT/.test(t.name); pl = ganados(l); pv = ganados(v);
        // Por retiro gana quien siguió: se le completan los sets que hacen falta para ganar.
        if (retiro && (l.winner || v.winner)) { const hacen = cinco ? 3 : 2; if (l.winner) pl = hacen; else pv = hacen; }
      } else if (t.state === "in") {
        const n = Math.max(1, sl.length, num(c.status.period));
        estado = n > 1 ? "Q3" : "Q1"; texto = /SUSPEND|DELAY/.test(t.name) ? "Suspendido" : `Set ${n}`; pl = ganados(l); pv = ganados(v);
      }
      if (estado === "NS" || estado === "CANC" || estado === "PST") { sl = []; sv = []; }
      out.push({
        id: String(BASE + Number(c.id)), inicio: new Date(c.date).toISOString(), sinHora: estado === "NS" && c.timeValid === false, estado, texto, liga: liga(torneo, wta), ronda, retiro, cinco, wta,
        local: jugador(l.id, dato(l)), visitante: jugador(v.id, dato(v)), pl, pv, cuartosLocal: sl, cuartosVisitante: sv, tb,
        _e: e.id, _t: torneo, _j: { [l.id]: dato(l), [v.id]: dato(v) }
      });
    });
  });
  return out;
}
// ESPN marca "a 5 sets" los Juegos Olímpicos (son a 3) y dio la clasificación de Australia 2024 como cuadro principal.
const GRAND_SLAM = /^(Australian Open|Roland Garros|French Open|Wimbledon|US Open)$/;
function corregir(f, torneo) {
  if (!(f[9] & 2)) return f;
  const gs = GRAND_SLAM.test(torneo), previa = torneo === "Australian Open" && f[1] >= Date.UTC(2024, 0, 1) / 60000 && f[1] < Date.UTC(2024, 0, 14) / 60000;
  let l = 0, v = 0; for (let i = 0; i < f[6].length; i++) parseInt(f[6][i], 36) > parseInt(f[7][i], 36) ? l++ : v++;
  if (gs && !previa && ((f[9] & 1) || Math.max(l, v) > 2)) return f;
  const g = f.slice(); g[9] &= ~2; if (gs) g[3] = "Clasificación"; return g;
}
const publico = x => { const { _e, _t, _j, ...r } = x; return r; };
const enJuego = e => e === "Q1" || e === "Q3";

// ---------- Historial ----------
// Fila: [id, minutos desde 1970, torneo, ronda, local, visitante, games local, games visitante (base 36), tie-breaks "set.l.v,…", marcas]
// Marcas: 1 retiro · 2 a cinco sets · 4 WTA · 8 ganó el visitante
const aFila = x => [Number(x.id) - BASE, Math.round(Date.parse(x.inicio) / 60000), x._e, x.ronda, x.local.id - BASE, x.visitante.id - BASE,
  ...[x.cuartosLocal, x.cuartosVisitante].map(l => l.map(n => n.toString(36)).join("")), x.tb.map(t => t.join(".")).join(","), (x.retiro ? 1 : 0) | (x.cinco ? 2 : 0) | (x.wta ? 4 : 0) | (x.pv > x.pl ? 8 : 0)];

// Cada año es un solo blob que se escribe entero (los blobs tardan hasta un minuto en mostrar lo último
// escrito: repartir un año en varias escrituras seguidas perdía partidos).
function sumarAnio(g, a, eventos) {
  const m = new Map(g.partidos.map(f => [f[0], f])), antes = m.size;
  eventos.filter(e => String(e.id).split("-")[1] === String(a)).forEach(e => deEvento(e)
    .filter(x => x.estado === "FT" && x.cuartosLocal.length && x.cuartosLocal.length === x.cuartosVisitante.length && x.pl !== x.pv)
    .forEach(x => { const f = aFila(x); m.set(f[0], f); g.torneos[x._e] = x._t; Object.assign(g.jugadores, x._j); }));
  g.partidos = [...m.values()].sort((x, y) => x[1] - y[1]);
  return m.size - antes;
}
// Una pasada: si falta algún año lo carga completo; si no, repasa el año en curso desde dos días antes de la
// última vez (cada torneo llega siempre entero). El torneo de la primera semana puede empezar en diciembre.
// d: {hay() → años guardados, leer(año), guardar(año, valor), rango(desde, hasta) → torneos de ESPN}.
async function avanzar(d, hoy, sumarDias, pedido) {
  const actual = Number(hoy.slice(0, 4)), hay = new Set((await d.hay()).map(Number));
  let falta = pedido || null;
  for (let a = Number(DESDE.slice(0, 4)); a <= actual && !falta; a++) if (!hay.has(a)) falta = a;
  if (falta) {
    const g = { hasta: hoy, torneos: {}, jugadores: {}, partidos: [] }, fin = `${falta}-12-31` < hoy ? `${falta}-12-31` : hoy, tramos = [];
    for (let x = `${falta - 1}-12-20`; x <= fin; x = sumarDias(x, 31)) { const y = sumarDias(x, 30); tramos.push([x, y < fin ? y : fin]); }
    for (let i = 0; i < tramos.length; i += 3) (await Promise.all(tramos.slice(i, i + 3).map(t => d.rango(...t)))).forEach(l => sumarAnio(g, falta, l));
    await d.guardar(falta, g);
    return { anio: falta, partidos: g.partidos.length, jugadores: Object.keys(g.jugadores).length };
  }
  const out = {};
  for (const a of hoy.slice(5) >= "12-20" ? [actual, actual + 1] : hoy.slice(5) <= "01-05" ? [actual - 1, actual] : [actual]) {
    const g = await d.leer(a) || { hasta: hoy, torneos: {}, jugadores: {}, partidos: [] };
    const n = sumarAnio(g, a, await d.rango(sumarDias(g.hasta, -2), hoy));
    g.hasta = hoy;
    if (g.partidos.length) await d.guardar(a, g);
    out[a] = { nuevos: n, partidos: g.partidos.length };
  }
  return out;
}

// Arma las consultas sobre los años leídos. ESPN tiene jugadores repetidos con dos ids (cambia un guion o
// un acento): se unen por nombre, y un mismo partido cargado dos veces queda una sola vez.
function historial(anios) {
  const jug = Object.assign({}, ...anios.map(g => g.jugadores));
  const llave = j => String(j[0]).normalize("NFD").replace(/[^a-zA-Z ]/g, c => c === "-" ? " " : "").toLowerCase().trim() + (j[4] ? "|w" : "|m");
  const n = {}, porNombre = {}, unir = {}, torneos = {}, porJug = new Map(), porId = new Map(), vistos = new Map();
  anios.forEach(g => { Object.assign(torneos, g.torneos); g.partidos.forEach(f => { n[f[4]] = (n[f[4]] || 0) + 1; n[f[5]] = (n[f[5]] || 0) + 1; }); });
  Object.keys(jug).forEach(id => { const k = llave(jug[id]); if (!porNombre[k] || (n[id] || 0) > (n[porNombre[k]] || 0)) porNombre[k] = id; });
  Object.keys(jug).forEach(id => { const c = porNombre[llave(jug[id])]; if (c !== id) unir[id] = Number(c); });
  const canon = id => unir[id] || Number(id);
  let total = 0;
  anios.flatMap(g => g.partidos).sort((a, b) => b[1] - a[1]).forEach(f0 => {
    const f = corregir(f0, torneos[f0[2]]).slice(); f[4] = canon(f[4]); f[5] = canon(f[5]);
    const k = `${f[4] < f[5] ? [f[4], f[5], f[6], f[7]] : [f[5], f[4], f[7], f[6]]}`;
    porId.set(f[0], f);
    // El mismo cruce con el mismo resultado a menos de 10 días y sin rondas distintas es un repetido (Australia 2022 está
    // dos veces; en 2020 y 2021 hay partidos cargados de nuevo sin la ronda).
    // En los Grand Slams las rondas ya están completas: lo que viene sin ronda es siempre un repetido.
    if (f[4] === f[5] || (!f[3] && GRAND_SLAM.test(torneos[f[2]]))) return;
    const o = vistos.get(k);
    if (o && o[1] - f[1] < 14400 && (!o[3] || !f[3] || o[3] === f[3])) { o[3] = o[3] || f[3]; return; }
    vistos.set(k, f); total++;
    [f[4], f[5]].forEach(j => { if (!porJug.has(j)) porJug.set(j, []); porJug.get(j).push(f); });
  });
  const dePartido = f => {
    const games = s => [...s].map(c => parseInt(c, 36)), sl = games(f[6]), sv = games(f[7]), retiro = !!(f[9] & 1), cinco = !!(f[9] & 2), wta = !!(f[9] & 4), hacen = cinco ? 3 : 2;
    let pl = sl.filter((g, i) => g > sv[i]).length, pv = sv.filter((g, i) => g > sl[i]).length;
    if (retiro) { const ult = sl.length - 1, cerrado = Math.max(sl[ult], sv[ult]) >= 6 && Math.abs(sl[ult] - sv[ult]) >= 2; if (!cerrado) { if (sl[ult] > sv[ult]) pl--; else if (sv[ult] > sl[ult]) pv--; } if (f[9] & 8) pv = hacen; else pl = hacen; }
    const quien = id => jugador(id, jug[id] || ["Jugador", "Jugador", null, null]);
    return { id: String(BASE + f[0]), inicio: new Date(f[1] * 60000).toISOString(), estado: "FT", texto: null, liga: liga(torneos[f[2]] || "Torneo", wta), ronda: f[3], retiro, cinco, wta,
      local: quien(f[4]), visitante: quien(f[5]), pl, pv, cuartosLocal: sl, cuartosVisitante: sv, tb: f[8] ? f[8].split(",").map(t => t.split(".").map(Number)) : [] };
  };
  return {
    total, todos: () => { const m = new Map(); porJug.forEach(l => l.forEach(f => m.set(f[0], f))); return [...m.values()].map(dePartido); }, jugadores: Object.keys(n).length, canon: id => BASE + canon(Number(id) - BASE),
    porId: id => { const f = porId.get(Number(id) - BASE); return f ? dePartido(f) : null; },
    // Del más nuevo al más viejo. rival: solo los cruces.
    ultimos: (id, antes, cuantos, rival) => {
      const corte = antes ? Date.parse(antes) / 60000 : Infinity, r = rival ? canon(rival - BASE) : null, out = [];
      for (const f of porJug.get(canon(id - BASE)) || []) { if (f[1] >= corte || (r && f[4] !== r && f[5] !== r)) continue; out.push(dePartido(f)); if (out.length >= cuantos) break; }
      return out;
    },
    // Para el buscador: [id, nombre, corto, bandera, país], de más a menos partidos.
    lista: minimo => [...porJug.entries()].filter(([, l]) => l.length >= minimo).sort((a, b) => b[1].length - a[1].length).filter(([id]) => jug[id]).map(([id]) => [BASE + id, ...jug[id].slice(0, 4), jug[id][4]])
  };
}
// Lo que usan H2H, Líneas y Resultados. est: games del partido y del primer set. corto: terminó por retiro.
function paraHistorial(x) {
  const r = { id: Number(x.id), inicio: x.inicio, tipo: null, liga: x.liga, local: x.local.id, visitante: x.visitante.id, ronda: x.ronda, sinHora: x.sinHora };
  if (x.estado !== "FT") return r;
  const suma = l => l.reduce((a, b) => a + b, 0), est = {};
  [[x.local.id, x.cuartosLocal], [x.visitante.id, x.cuartosVisitante]].forEach(([id, s]) => { est[id] = { games: suma(s), s1: s[0] }; });
  return { ...r, pl: x.pl, pv: x.pv, periodos: x.cuartosLocal.length, corto: x.retiro, cinco: x.cinco, sl: x.cuartosLocal, sv: x.cuartosVisitante, tb: x.tb, est };
}
const conNombres = (r, partidos) => { const equipos = {}; partidos.forEach(p => [p.local, p.visitante].forEach(e => { equipos[e.id] = e; })); return { ...r, equipos }; };

module.exports = { BASE, DESDE, deEvento, publico, enJuego, aFila, avanzar, historial, paraHistorial, conNombres };
