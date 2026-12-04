// npm run smoke -- https://your-app.onrender.com
import WebSocket from "ws";

const base = (process.argv[2] ?? "http://localhost:4000").replace(/\/$/, "");
console.log("health", await (await fetch(`${base}/api/health`)).json());

const ws = new WebSocket(`${base.replace(/^http/, "ws")}/ws/stream`);
const send = (event: string, payload: object) => ws.send(JSON.stringify({ event, payload }));
const timer = setTimeout(() => { console.error("FAIL timeout"); process.exit(1); }, 40000);

ws.on("open", () => send("session.start", { sourceMode: "mic" }));
ws.on("error", (e) => { console.error("FAIL", e.message); process.exit(1); });
ws.on("message", async (d) => {
  const { event, payload } = JSON.parse(d.toString());
  console.log(event, payload.code ?? "", payload.message ?? "");
  if (event === "session.error" && !payload.shareSlug) process.exitCode = 1;
  if (event === "session.started") {
    for (let i = 0; i < 4; i++) ws.send(Buffer.alloc(8000)); // 1s silence
    setTimeout(() => send("session.stop", { durationSec: 1 }), 1000);
  }
  if (event === "session.completed") {
    const r = await fetch(`${base}/api/notes/${payload.shareSlug}`);
    console.log("GET notes", r.status, payload.shareUrl);
    clearTimeout(timer);
    ws.close();
  }
});
