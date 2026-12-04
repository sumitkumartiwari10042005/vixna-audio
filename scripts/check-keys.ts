// npm run check -> verifies STT key, LLM key + model, DB
import "dotenv/config";
import { GoogleGenAI } from "@google/genai";
import pg from "pg";
import WebSocket from "ws";
import { buildSttUrl, sttHeaders } from "../src/stt.js";

async function check(name: string, fn: () => Promise<unknown>) {
  try { await fn(); console.log("OK  ", name); }
  catch (e) { console.log("FAIL", name, (e as Error).message); process.exitCode = 1; }
}

await check(`STT ${process.env.STT_PROVIDER}`, () => new Promise<void>((res, rej) => {
  const ws = new WebSocket(buildSttUrl(), { headers: sttHeaders(), handshakeTimeout: 8000 });
  const done = () => { ws.close(); res(); };
  // AssemblyAI can accept the socket then reject; wait for Begin
  if (process.env.STT_PROVIDER === "assemblyai") {
    ws.on("message", (d) => { if (JSON.parse(d.toString()).type === "Begin") done(); });
    ws.on("close", (code, why) => rej(new Error(`closed ${code} ${why}`)));
  } else ws.on("open", done);
  ws.on("unexpected-response", (_q, r) => { rej(new Error(`${r.statusCode} ${r.headers["dg-error"] ?? ""}`)); ws.terminate(); });
  ws.on("error", rej);
}));

await check(`LLM ${process.env.LLM_MODEL}`, () =>
  new GoogleGenAI({ apiKey: process.env.LLM_API_KEY }).models.generateContent({
    model: process.env.LLM_MODEL!, contents: 'Reply with JSON {"ok":true}', config: { responseMimeType: "application/json" },
  }));

await check("DB meetings table", async () => {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 8000 });
  await c.connect();
  try { await c.query("SELECT 1 FROM meetings LIMIT 1"); } finally { await c.end(); }
});
