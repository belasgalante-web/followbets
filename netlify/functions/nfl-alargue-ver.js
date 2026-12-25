// TEMPORAL (rama nfl-alargue, no publicar).
const { connectLambda, getStore } = require("@netlify/blobs");
exports.handler = async e => { connectLambda(e); const d = await getStore("nfl-espn").get("alargue", { type: "json" }), c = await getStore("nfl-elo").get("cursor", { type: "json" }); return { statusCode: 200, headers: { "Content-Type": "text/plain; charset=utf-8" }, body: JSON.stringify({ d, cursorElo: c }, null, 1) }; };
