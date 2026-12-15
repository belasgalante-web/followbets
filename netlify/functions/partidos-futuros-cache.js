// Función programada — corre sola cada 5 horas y cachea en Blobs los fixtures de
// mañana + los 5 días siguientes (las 6 fechas que Games muestra además de HOY, ver
// partidos-dia-cache.js para la de hoy, que se cachea cada 1 minuto en vez de 5 horas).
//
// Estos 4 días no tienen nada "en vivo" que justifique una frecuencia alta — lo único
// que puede cambiar ahí es una reprogramación o suspensión de partido, no un marcador.
// Un cron cada 5 horas (6 pedidos por corrida, ~29/día en total) alcanza de sobra y es
// prácticamente gratis frente al plan de 7.500 pedidos/día.
//
// Guarda en el mismo store y con la misma forma de clave que partidos-dia-cache.js
// ("games-cache", clave "fixtures-dia-<fecha>") — la acción "fixtures-dia-cache" de
// football.js no distingue de dónde vino el dato, solo lee por fecha.

const { getStore, connectLambda } = require("@netlify/blobs");

const BASE_URL = "https://v3.football.api-sports.io";
const TZ = "America/Argentina/Buenos_Aires";

function fechaArgentina(offsetDias) {
  const d = new Date();
  // Partimos de la fecha de HOY en Argentina (no en UTC) y sumamos los días desde ahí,
  // mismo criterio que usa el frontend (fechaISOParaIdx) para las 5 pestañas de Games.
  const hoyArg = new Date(d.toLocaleString("en-US", { timeZone: TZ }));
  hoyArg.setDate(hoyArg.getDate() + offsetDias);
  return hoyArg.toLocaleDateString("en-CA");
}

exports.handler = async function (event) {
  connectLambda(event);
  const API_KEY = process.env.API_FOOTBALL_KEY;
  if (!API_KEY) return responder(500, { error: "Falta configurar API_FOOTBALL_KEY." });

  const store = getStore("games-cache");
  const fechas = [1, 2, 3, 4, 5, 6].map(fechaArgentina); // Games muestra hoy + 6 días (27/10)
  const resultados = [];
  const errores = [];

  for (const fecha of fechas) {
    try {
      const resp = await fetch(`${BASE_URL}/fixtures?date=${fecha}&timezone=${encodeURIComponent(TZ)}`, {
        headers: { "x-apisports-key": API_KEY }
      });
      const data = await resp.json();
      const erroresAPI = extraerErrores(data);
      if (erroresAPI.length) {
        errores.push({ fecha, erroresAPI });
        continue;
      }
      await store.setJSON(`fixtures-dia-${fecha}`, {
        fecha,
        actualizado: new Date().toISOString(),
        response: data.response || []
      });
      resultados.push({ fecha, cantidad: (data.response || []).length });
    } catch (e) {
      errores.push({ fecha, error: e.message });
    }
  }

  return responder(200, { resultados, errores });
};

function extraerErrores(data) {
  const erroresAPI = [];
  if (data && data.errors) {
    if (Array.isArray(data.errors) && data.errors.length) erroresAPI.push(...data.errors);
    else if (typeof data.errors === "object" && Object.keys(data.errors).length) erroresAPI.push(...Object.values(data.errors));
  }
  return erroresAPI;
}

function responder(statusCode, bodyObj) {
  return { statusCode, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, body: JSON.stringify(bodyObj) };
}
