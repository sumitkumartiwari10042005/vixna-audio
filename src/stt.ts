import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { AUDIO_CONFIG, type TranscriptLine, type TranscriptType } from "./types.js";

export const sttEndpoint = { // mutable for tests
  deepgram: "wss://api.deepgram.com/v1/listen",
  assemblyai: "wss://streaming.assemblyai.com/v3/ws",
};

const isAssembly = () => process.env.STT_PROVIDER === "assemblyai";

export function sttHeaders(): Record<string, string> {
  const key = process.env.STT_API_KEY ?? "";
  return { Authorization: isAssembly() ? key : `Token ${key}` };
}

export const LANGUAGES = ["multi", "en", "hi", "es", "fr", "de"] as const;
export type SttLanguage = (typeof LANGUAGES)[number];

export function buildSttUrl(language: SttLanguage = "multi"): string {
  if (isAssembly()) {
    const a = new URLSearchParams({
      speech_model: "universal-3-6-pro",
      encoding: "pcm_s16le", // same bytes as linear16
      sample_rate: String(AUDIO_CONFIG.SAMPLE_RATE),
      speaker_labels: "true",
    });
    // unset = auto code-switching; else bias to chosen language (+ English)
    if (language !== "multi") a.set("language_codes", JSON.stringify([...new Set([language, "en"])]));
    return `${sttEndpoint.assemblyai}?${a}`;
  }
  const q = new URLSearchParams({
    model: "nova-3",
    language,
    encoding: AUDIO_CONFIG.ENCODING,
    sample_rate: String(AUDIO_CONFIG.SAMPLE_RATE),
    channels: String(AUDIO_CONFIG.CHANNELS),
    interim_results: "true",
    smart_format: "true",
    diarize_model: "latest",
    endpointing: "300",
  });
  return `${sttEndpoint.deepgram}?${q}`;
}

// start/end in seconds; speaker is 0-based
interface Word { word: string; punctuated_word?: string; start: number; end: number; speaker?: number }

export interface SttHandlers {
  onLine: (type: TranscriptType, line: TranscriptLine) => void;
  onError: (message: string, recoverable: boolean) => void;
}

const BYTES_PER_MS = (AUDIO_CONFIG.SAMPLE_RATE * AUDIO_CONFIG.CHANNELS * 2) / 1000;
const MAX_RECONNECTS = 3;

export function formatTimestamp(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export class SttBridge {
  private ws: WebSocket | null = null;
  private keepAlive?: NodeJS.Timeout;
  private pending: Buffer[] = [];
  private bytesSent = 0;
  private offsetMs = 0;
  private reconnects = 0;
  private closing = false;
  private seq = 1;
  private interimId = randomUUID();
  private lastSpeaker = 0;

  constructor(private handlers: SttHandlers, private language: SttLanguage = "multi") {}

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(buildSttUrl(this.language), {
        headers: sttHeaders(),
        handshakeTimeout: 8000,
      });
      let opened = false;
      this.ws = ws;
      ws.on("open", () => {
        opened = true;
        // STT timestamps restart at 0 on each new socket
        this.offsetMs = this.bytesSent / BYTES_PER_MS;
        for (const c of this.pending.splice(0)) this.send(c);
        this.keepAlive = setInterval(() => {
          if (!isAssembly() && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "KeepAlive" }));
        }, 5000);
        resolve();
      });
      ws.on("message", (data) => this.handleMessage(data.toString()));
      ws.on("unexpected-response", (_req, res) => {
        const why = res.headers["dg-error"] ?? res.statusCode;
        console.error("[stt] rejected:", why);
        ws.terminate();
        reject(new Error(`STT rejected: ${why}`));
      });
      ws.on("error", (e) => {
        console.error("[stt]", e.message);
        if (!opened) reject(e);
      });
      ws.on("close", () => {
        clearInterval(this.keepAlive);
        if (opened && !this.closing) void this.reconnect();
      });
    });
  }

  private async reconnect(): Promise<void> {
    while (!this.closing && this.reconnects < MAX_RECONNECTS) {
      this.reconnects++;
      this.handlers.onError("Transcription dropped, reconnecting", true);
      try {
        await this.open();
        if (this.closing) this.ws?.close();
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    if (!this.closing) this.handlers.onError("Transcription lost. Stop to save notes.", false);
  }

  send(chunk: Buffer): void {
    if (this.closing) return;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(chunk);
      this.bytesSent += chunk.length;
    } else if (this.pending.length < 40) {
      this.pending.push(chunk); // ~10s buffer during reconnect
    }
  }

  /** Flush trailing words, then close. Resolves even if STT hangs. */
  close(timeoutMs = 4000): Promise<void> {
    this.closing = true;
    clearInterval(this.keepAlive);
    const ws = this.ws;
    if (!ws || ws.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(() => { ws.terminate(); resolve(); }, timeoutMs);
      ws.once("close", () => { clearTimeout(t); resolve(); });
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: isAssembly() ? "Terminate" : "CloseStream" }));
      else ws.terminate();
    });
  }

  private handleMessage(raw: string): void {
    let msg: any;
    try { msg = JSON.parse(raw); } catch { return; }
    if (isAssembly()) {
      if (msg.type === "Turn") this.emitWords(this.assemblyWords(msg), !!msg.end_of_turn);
    } else if (msg.type === "Results") {
      this.emitWords(msg.channel?.alternatives?.[0]?.words ?? [], !!msg.is_final);
    }
  }

  /** AssemblyAI: ms timestamps, speakers "A", "B" or "PENDING" */
  private assemblyWords(msg: any): Word[] {
    const index = (s?: string) => (s && /^[A-Z]$/.test(s) ? s.charCodeAt(0) - 65 : undefined);
    return (msg.words ?? []).map((w: any) => {
      this.lastSpeaker = index(w.speaker) ?? index(msg.speaker_label) ?? this.lastSpeaker;
      return { word: w.text, start: w.start / 1000, end: w.end / 1000, speaker: this.lastSpeaker };
    });
  }

  private emitWords(words: Word[], isFinal: boolean): void {
    if (!words.length) return;

    // split one result into runs of same speaker
    const runs: Word[][] = [];
    for (const w of words) {
      const run = runs.at(-1);
      if (run && run[0].speaker === w.speaker) run.push(w);
      else runs.push([w]);
    }

    if (isFinal) {
      for (const run of runs) {
        this.handlers.onLine("final", this.toLine(run, this.interimId, this.seq++, true));
        this.interimId = randomUUID();
      }
    } else {
      // UI holds one interim line: whole text, latest speaker
      const line = this.toLine(words, this.interimId, this.seq, false);
      line.speakerLabel = this.label(words.at(-1)!);
      this.handlers.onLine("interim", line);
    }
  }

  private label(w: Word): string {
    return `Speaker ${(w.speaker ?? 0) + 1}`;
  }

  private toLine(words: Word[], id: string, sequenceNum: number, isFinal: boolean): TranscriptLine {
    const startMs = Math.round(this.offsetMs + words[0].start * 1000);
    return {
      id,
      sequenceNum,
      speakerLabel: this.label(words[0]),
      text: words.map((w) => w.punctuated_word ?? w.word).join(" "),
      startMs,
      endMs: Math.round(this.offsetMs + words.at(-1)!.end * 1000),
      timestampLabel: formatTimestamp(startMs),
      isFinal,
    };
  }
}
