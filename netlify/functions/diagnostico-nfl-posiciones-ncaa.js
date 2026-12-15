// Diagnóstico puntual, descartable — para el problema real: en NCAA la tabla de posiciones
// sale en un solo bloque con ~130 equipos, sin dividir por conferencia. La sospecha es que la
// API no llena el mismo campo "division"/"conference" que sí llena para NFL. Este diagnóstico
// muestra, para NCAA, qué campos trae CADA equipo y qué valores únicos tienen.
//
// Uso: ?season=2026 (temporada a probar; por defecto la vigente)
// Gasta 1-2 pedidos del plan.

const BASE_URL = "https://v1.american-football.api-sports.io";

exports.handler = async function (event) {
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return salida({ error: "Falta API_FOOTBALL_KEY." });
  const headers = { "x-apisports-key": API_KEY };
  const p = event.queryStringParameters || {};

  const pedir = async ruta => (await fetch(`${BASE_URL}${ruta}`, { headers })).json();

  try {
    let temporada = p.season;
    if (!temporada) {
      const ligas = await pedir(`/leagues?id=2`);
      const item = (ligas.response || [])[0];
      const vigente = item && (item.seasons || []).find(s => s.current);
      temporada = vigente ? vigente.year : new Date().getFullYear();
    }

    const data = await pedir(`/standings?league=2&season=${temporada}`);
    const lista = data.response || [];
    if (!lista.length) return salida({ error: "Sin datos.", temporada, errores: data.errors || null, cantidad: lista.length });

    const camposPresentes = [...new Set(lista.flatMap(e => Object.keys(e)))];
    const valoresDivision = [...new Set(lista.map(e => e.division).filter(v => v !== undefined))];
    const valoresConference = [...new Set(lista.map(e => e.conference).filter(v => v !== undefined))];
    // por si el campo tiene otro nombre — buscamos cualquier valor de texto que se repita
    // en varios equipos (candidato a ser el agrupador real)
    const candidatosTexto = {};
    lista.forEach(e => {
      Object.entries(e).forEach(([k, v]) => {
        if (typeof v === "string" && v.length < 40) {
          candidatosTexto[k] = candidatosTexto[k] || new Set();
          candidatosTexto[k].add(v);
        }
      });
    });
    const resumenCandidatos = {};
    Object.entries(candidatosTexto).forEach(([k, set]) => {
      if (set.size > 1 && set.size < 30) resumenCandidatos[k] = [...set];
    });

    return salida({
      temporada,
      cantidadEquipos: lista.length,
      camposPresentesEnCadaEquipo: camposPresentes,
      valoresDeDivision: valoresDivision,
      valoresDeConference: valoresConference,
      camposDeTextoQueSeRepiten_candidatosParaAgrupar: resumenCandidatos,
      muestraCompleta_primerEquipo: lista[0],
      muestraCompleta_equipoDelMedio: lista[Math.floor(lista.length / 2)]
    });
  } catch (e) {
    return salida({ error: e.message });
  }
};

function salida(obj) {
  return { statusCode: 200, headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(obj, null, 2) };
}
