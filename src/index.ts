import "dotenv/config";
import { randomInt, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import path from "node:path";
import cors from "cors";
import express from "express";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import type { TargetLanguage } from "./llm.js";
import type { MeetingNotes, MeetingRecord, RecordingSource, TranscriptLine } from "./types.js";

// db.js reads env at load -> import after dotenv
const { cacheMeeting, saveMeeting, getMeetingBySlug } = await import("./db.js");
const { SttBridge, LANGUAGES } = await import("./stt.js");
const { generateNotes, translateLines, TARGETS } = await import("./llm.js");

const PORT = Number(process.env.PORT ?? 4000);
const ORIGINS = (process.env.CORS_ORIGIN ?? "http://localhost:3000")
  .split(",").map((s) => s.trim().replace(/\/$/, ""));
const SOURCES: RecordingSource[] = ["mic", "tab", "tab_and_mic"];
const LLM_TIMEOUT_MS = 20000;

const app = express();
app.use(cors({ origin: ORIGINS }));

// dev tester; remove before demo
app.get("/test", (_req, res) => {
  res.sendFile(path.resolve("test.html"));
});

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

app.get("/api/notes/:shareSlug", async (req, res) => {
  try {
    const meeting = await getMeetingBySlug(req.params.shareSlug);
    if (!meeting) return void res.status(404).json({ error: "NOT_FOUND" });
    res.json({ access: "read_only", meeting });
  } catch (e) {
    console.error("[api]", e);
    res.status(503).json({ error: "DB_UNAVAILABLE" });
  }
});

const server = createServer(app);
const wss = new WebSocketServer({
  server,
  path: "/ws/stream",
  maxPayload: 1024 * 1024,
  // no Origin header = non-browser client (smoke test)
  verifyClient: ({ origin }: { origin?: string }) => !origin || ORIGINS.includes(origin),
});

function makeSlug(): string {
  const abc = "abcdefghijklmnopqrstuvwxyz0123456789";
  return Array.from({ length: 8 }, () => abc[randomInt(abc.length)]).join("");
}

function defaultTitle(d: Date): string {
  const f = (o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", ...o }).format(d);
  return `Meeting - ${f({ month: "short", day: "numeric" })}, ${f({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`;
}

async function safeNotes(lines: TranscriptLine[], target: TargetLanguage): Promise<{ notes: MeetingNotes; failed: boolean }> {
  const fallback: MeetingNotes = {
    summary: "Summary unavailable — full transcript preserved.",
    decisions: [], actionItems: [], generatedAt: new Date().toISOString(),
  };
  if (!lines.length) return { notes: { ...fallback, summary: "No speech detected." }, failed: false };
  let timer: NodeJS.Timeout | undefined;
  try {
    const notes = await Promise.race([
      generateNotes(lines, target),
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error("LLM timeout")), LLM_TIMEOUT_MS); }),
    ]);
    return { notes, failed: false };
  } catch (e) {
    console.error("[llm]", e);
    return { notes: fallback, failed: true };
  } finally {
    clearTimeout(timer);
  }
}

wss.on("connection", (client) => {
  let meeting: MeetingRecord | null = null;
  let stt: InstanceType<typeof SttBridge> | null = null;
  let starting = false;
  let finished = false;
  let target: TargetLanguage = "en";

  const emit = (event: string, payload: object) => {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ event, payload }));
  };
  const fail = (code: string, message: string, recoverable: boolean) =>
    emit("session.error", { code, message, recoverable });

  async function start(payload: { title?: string; sourceMode?: RecordingSource; language?: string; maxSpeakers?: number; targetLanguage?: string }) {
    if (starting || meeting) return;
    const sourceMode = payload?.sourceMode;
    if (!sourceMode || !SOURCES.includes(sourceMode)) return fail("INVALID_AUDIO", "Bad sourceMode", true);
    starting = true;
    if (payload.targetLanguage && Object.hasOwn(TARGETS, payload.targetLanguage)) {
      target = payload.targetLanguage as TargetLanguage;
    }
    const language = LANGUAGES.find((l) => l === payload.language) ?? "multi";
    const n = Number(payload.maxSpeakers);
    const maxSpeakers = Number.isInteger(n) && n >= 1 && n <= 10 ? n : undefined;
    const bridge = new SttBridge({
      onLine: (type, line) => {
        if (type === "final") meeting?.transcript.push(line);
        emit("transcript.update", { type, line });
      },
      onError: (message, recoverable) => fail("STT_DISCONNECTED", message, recoverable),
    }, language, maxSpeakers);
    try {
      await bridge.open();
    } catch {
      starting = false;
      return fail("STT_DISCONNECTED", "Could not reach transcription service", true);
    }
    if (client.readyState !== WebSocket.OPEN) return void bridge.close();
    const now = new Date();
    stt = bridge;
    meeting = {
      id: randomUUID(),
      shareSlug: makeSlug(),
      title: String(payload.title ?? "").trim().slice(0, 255) || defaultTitle(now),
      sourceMode,
      status: "recording",
      startedAt: now.toISOString(),
      endedAt: null,
      durationSec: 0,
      transcript: [],
      notes: null,
    };
    starting = false;
    emit("session.started", { meetingId: meeting.id, shareSlug: meeting.shareSlug, startedAt: meeting.startedAt });
  }

  async function stop(durationSec?: number, speakerNames?: Record<string, unknown>) {
    const m = meeting;
    if (!m || finished) return;
    finished = true;
    m.status = "processing";
    m.endedAt = new Date().toISOString();
    const elapsed = (Date.parse(m.endedAt) - Date.parse(m.startedAt)) / 1000;
    m.durationSec = Math.max(0, Math.round(Number.isFinite(durationSec) ? durationSec! : elapsed));
    emit("session.processing", { meetingId: m.id, message: "Generating notes..." });
    cacheMeeting(m);
    await stt?.close(); // trailing finals arrive before this resolves
    // swap "Speaker N" for typed names, before notes + DB
    for (const line of m.transcript) {
      const name = speakerNames?.[line.speakerLabel];
      if (typeof name === "string" && name.trim()) line.speakerLabel = name.trim().slice(0, 40);
    }
    const [{ notes, failed }, translated] = await Promise.all([
      safeNotes(m.transcript, target),
      translateLines(m.transcript, target),
    ]);
    m.transcript = translated;
    m.notes = notes;
    m.status = "ready";
    if (failed) fail("LLM_FAILED", "Notes generation failed; transcript saved", true);
    try {
      await saveMeeting(m);
    } catch (e) {
      console.error("[db] save failed, serving from RAM:", e);
    }
    emit("session.completed", {
      meetingId: m.id,
      shareSlug: m.shareSlug,
      shareUrl: `${ORIGINS[0]}/notes/${m.shareSlug}`,
      notes,
    });
  }

  client.on("message", (data: RawData, isBinary) => {
    if (isBinary) {
      if (!finished) stt?.send(data as Buffer);
      return;
    }
    let msg: { event?: string; payload?: any };
    try { msg = JSON.parse(data.toString()); } catch { return fail("INVALID_AUDIO", "Bad JSON frame", true); }
    if (msg?.event === "session.start") void start(msg.payload);
    else if (msg?.event === "session.stop") void stop(msg.payload?.durationSec, msg.payload?.speakerNames);
  });

  client.on("error", (e) => console.error("[ws]", e.message));
  // tab closed without stop -> still save
  client.on("close", () => void stop());

  const ping = setInterval(() => client.ping(), 30000);
  client.on("close", () => clearInterval(ping));
});

server.listen(PORT, () => console.log(`[vinxa] :${PORT}  origins=${ORIGINS.join(",")}`));
