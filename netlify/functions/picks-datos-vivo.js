// Programada cada 2 minutos (26/12/2026, pedido de Daniel): actualiza en el servidor los datos de los
// partidos de los picks que están en juego, para que la app de todos los usuarios lea lo mismo sin
// consultar la API cada uno (ver lib/picks-datos-comun.js). Si ningún pick tiene un partido empezado y
// sin terminar, no pide nada. Un partido que lleva más de 8 horas sin figurar terminado se vuelve a
// mirar como mucho una vez por hora; uno terminado se sigue pidiendo 10 minutos más (datos del final
// que la API publica tarde) y después no se vuelve a pedir.
const { connectLambda } = require("@netlify/blobs");
const { store, pedirClaves, guardar, claveLeg, fechaBA, cerrado, legNecesitaMitad } = require("./lib/picks-datos-comun");

exports.handler = async function (event) {
  try { connectLambda(event); } catch (e) {}
  const st = store();
  const r = await fetch(`${process.env.URL || "https://followbets.netlify.app"}/.netlify/functions/picks?action=list`);
  const picks = (await r.json()).picks || [];
  const indice = (await st.get("indice", { type: "json" }).catch(() => null)) || {};
  const ahora = Date.now(), falta = new Set(), fechasAm = {}, mitades = new Set();
  picks.forEach(pk => {
    if (pk.resultadoManual) return;
    (pk.legs || []).forEach(l => {
      const k = claveLeg(l), ko = Date.parse(l.kickoffISO);
      if (!k || !(ko <= ahora)) return;
      const x = indice[k];
      const mitad = legNecesitaMitad(l);
      if (mitad) mitades.add(String(l.fixtureId));
      // 28/12: un partido ya cerrado que se guardó sin estadísticas por tiempo se pide una vez más con ellas.
      if (cerrado(x, ahora) && !(mitad && !x.mit)) return;
      if (x && ko < ahora - 8 * 3600000 && ahora - x.t < 3600000) return;
      falta.add(k);
      if (k.startsWith("am:")) fechasAm[String(l.fixtureId)] = fechaBA(l.kickoffISO);
    });
  });
  if (!falta.size) return { statusCode: 200, body: "nada en juego" };
  await guardar(st, await pedirClaves([...falta], fechasAm, [...mitades]));
  return { statusCode: 200, body: `actualizados ${falta.size}` };
};
