import pg from "pg";
import type { MeetingRecord } from "./types.js";

const url = process.env.DATABASE_URL;
const useDb = !!url && !url.includes("user:password@host");
if (!useDb) console.warn("[db] DATABASE_URL not set -> in-memory only (lost on restart)");

const pool = useDb ? new pg.Pool({ connectionString: url, connectionTimeoutMillis: 5000, query_timeout: 8000 }) : null;
pool?.on("error", (e) => console.error("[db] pool", e.message));

// RAM copy keeps share link alive if DB insert fails
const cache = new Map<string, MeetingRecord>();

export function cacheMeeting(m: MeetingRecord): void {
  cache.set(m.shareSlug, m);
}

export async function saveMeeting(m: MeetingRecord): Promise<void> {
  cacheMeeting(m);
  if (!pool) return;
  await pool.query(
    `INSERT INTO meetings (id, share_slug, title, source_mode, status, started_at, ended_at, duration_sec, transcript_json, notes_json)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [m.id, m.shareSlug, m.title, m.sourceMode, m.status, m.startedAt, m.endedAt, m.durationSec,
     JSON.stringify(m.transcript), m.notes ? JSON.stringify(m.notes) : null],
  );
}

export async function getMeetingBySlug(slug: string): Promise<MeetingRecord | null> {
  const hit = cache.get(slug);
  if (hit) return hit;
  if (!pool) return null;
  const { rows } = await pool.query("SELECT * FROM meetings WHERE share_slug = $1", [slug]);
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    shareSlug: r.share_slug,
    title: r.title,
    sourceMode: r.source_mode,
    status: r.status,
    startedAt: r.started_at.toISOString(),
    endedAt: r.ended_at ? r.ended_at.toISOString() : null,
    durationSec: r.duration_sec,
    transcript: r.transcript_json,
    notes: r.notes_json,
  };
}
