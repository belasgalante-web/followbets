// Diagnóstico puntual, descartable — para construir la comparación contra cuotas de mercado
// (Predictor de Líneas). Muestra, para un partido NO iniciado, el catálogo de mercados de
// cuotas relevantes (Goles/Córners/Tiros/Tarjetas) con sus nombres EXACTOS de mercado y de
// casa de apuestas, y el formato de línea/cuota — para escribir el parser real contra datos
// confirmados, no supuestos. Devuelve un extracto filtrado, no el JSON completo (que para
// /odds puede ser enorme: decenas de casas × decenas de mercados).
//
// Uso: ?equipo1=Bayern&equipo2=Bodo             (busca el próximo NS entre esos equipos, hoy o en los próximos 7 días)
//      ?fixtureId=1234567                        (si ya se tiene el id)
// Gasta 1-2 pedidos del plan.
//
// 21/12 — Prueba de lectura de la página pública de Betano Argentina (pedido explícito de Daniel):
//      ?fuente=betano                 → pide la portada de www.betano.bet.ar desde Netlify
//      ?fuente=betano&ruta=/sport/futbol/   (cualquier ruta del sitio)
// Devuelve estado HTTP, encabezados clave, señales de bloqueo (captcha / país) y si la página
// trae el JSON embebido (window["initial_state"]). Solo lectura; no usa cuenta; si hay captcha
// o bloqueo, solo lo informa (no intenta saltarlo). No gasta pedidos del plan.

const BASE_URL = "https://v3.football.api-sports.io";
const PALABRAS_CLAVE = ["goal", "corner", "card", "shot"]; // Goles/Córners/Tarjetas/Tiros — en inglés, como vienen los nombres de mercado
const CASAS_PREFERIDAS = ["bet365", "marathonbet", "pinnacle"];

exports.handler = async function (event) {
  const q = event.queryStringParameters || {};
  if (q.fuente === "betano") return salida(await probarBetano(q.ruta || "/"));
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return salida({ error: "Falta API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};

  const pedir = async ruta => (await fetch(`${BASE_URL}${ruta}`, { headers })).json();

  try {
    let fixtureId = p.fixtureId;
    let encontrado = null;

    if (!fixtureId) {
      if (!p.equipo1 || !p.equipo2) return salida({ error: "Pasá fixtureId=X, o equipo1=Nombre&equipo2=Nombre." });
      const e1 = p.equipo1.toLowerCase(), e2 = p.equipo2.toLowerCase();
      for (let i = 0; i < 8 && !encontrado; i++) {
        const f = new Date(); f.setDate(f.getDate() + i);
        const fecha = f.toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
        const dia = await pedir(`/fixtures?date=${fecha}`);
        encontrado = (dia.response || []).find(fx => {
          const h = fx.teams.home.name.toLowerCase(), a = fx.teams.away.name.toLowerCase();
          return fx.fixture.status.short === "NS" && ((h.includes(e1) && a.includes(e2)) || (h.includes(e2) && a.includes(e1)));
        });
      }
      if (!encontrado) return salida({ error: "No encontré un partido NO iniciado entre esos equipos en los próximos 7 días." });
      fixtureId = encontrado.fixture.id;
    }

    const cuotas = await pedir(`/odds?fixture=${fixtureId}`);
    const bookmakers = (cuotas.response && cuotas.response[0] && cuotas.response[0].bookmakers) || [];

    const casasPresentes = bookmakers.map(b => b.name);
    const casasEncontradasPreferidas = casasPresentes.filter(n => CASAS_PREFERIDAS.some(p2 => n.toLowerCase().includes(p2)));

    // Mercados relevantes de las casas preferidas si están, si no de todas — recortado a
    // Goles/Córners/Tarjetas/Tiros y con las líneas centrales solamente (no las 20 variantes).
    const fuente = casasEncontradasPreferidas.length
      ? bookmakers.filter(b => casasEncontradasPreferidas.includes(b.name))
      : bookmakers;

    const mercadosPorCasa = fuente.slice(0, 5).map(b => ({
      casa: b.name,
      mercados: (b.bets || [])
        .filter(bet => PALABRAS_CLAVE.some(k => bet.name.toLowerCase().includes(k)))
        .map(bet => ({ nombre: bet.name, valores: (bet.values || []).slice(0, 12) }))
    }));

    const catalogoCompleto = [...new Set(bookmakers.flatMap(b => (b.bets || []).map(bet => bet.name)))].sort();

    return salida({
      fixtureId,
      partido: encontrado ? `${encontrado.teams.home.name} vs ${encontrado.teams.away.name}` : undefined,
      erroresAPI: cuotas.errors && Object.keys(cuotas.errors).length ? cuotas.errors : null,
      hayCuotas: bookmakers.length > 0,
      casasDisponibles_total: casasPresentes.length,
      casasPreferidasEncontradas: casasEncontradasPreferidas,
      mercadosPorCasa,
      catalogoCompletoDeMercados_soloNombres: catalogoCompleto
    });
  } catch (e) {
    return salida({ error: e.message });
  }
};

async function probarBetano(ruta) {
  const url = "https://www.betano.bet.ar" + ruta;
  const inicio = Date.now();
  try {
    const r = await fetch(url, { redirect: "manual", headers: {
      "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      "Accept": "text/html,application/json;q=0.9,*/*;q=0.8", "Accept-Language": "es-AR,es;q=0.9" } });
    const texto = await r.text();
    const bajo = texto.toLowerCase();
    const enc = {};
    ["server", "location", "content-type", "cf-ray", "cf-mitigated"].forEach(h => { const v = r.headers.get(h); if (v) enc[h] = v; });
    const m = texto.match(/window\["initial_state"\]\s*=\s*(\{[\s\S]*?\})\s*<\/script>/);
    let estadoInicial = null;
    if (m) { try { estadoInicial = { claves: Object.keys(JSON.parse(m[1])), largo: m[1].length }; } catch (e) { estadoInicial = { error: "no parsea", largo: m[1].length }; } }
    return {
      url, status: r.status, ms: Date.now() - inicio, encabezados: enc, largo: texto.length,
      señales: { splashBloqueoPais: bajo.includes("splash-screen"), challenge: /challenge|captcha|datadome/.test(bajo), initial_state: !!m },
      estadoInicial, inicio_html: texto.slice(0, 400)
    };
  } catch (e) { return { url, error: e.message }; }
}

function salida(obj) {
  return { statusCode: 200, headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(obj, null, 2) };
}
