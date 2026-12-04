export const AUDIO_CONFIG = {
  SAMPLE_RATE: 16000,         // 16 kHz required by streaming STT
  CHANNELS: 1,                // Mono stream (STT handles diarization)
  ENCODING: "linear16",       // 16-bit signed little-endian PCM (Int16Array)
  CHUNK_INTERVAL_MS: 250,     // Send audio packets every 250ms for <2s lag
  MAX_TRANSCRIPT_LAG_MS: 2000 // Hard SLA from hackathon brief
} as const;

export type RecordingSource = "mic" | "tab" | "tab_and_mic";

export type MeetingStatus = "recording" | "processing" | "ready" | "failed";

export type TranscriptType = "interim" | "final";

export interface TranscriptLine {
  id: string;                 // UUID
  sequenceNum: number;        // 1, 2, 3... strictly increasing
  speakerLabel: string;       // "Speaker 1", "Speaker 2"
  text: string;               // Utterance text
  originalText?: string;      // Set only if text was translated
  startMs: number;            // Milliseconds elapsed since recording start
  endMs: number;              // Milliseconds elapsed since recording start
  timestampLabel: string;     // Formatted "MM:SS" (e.g., "00:14")
  isFinal: boolean;           // true = locked in history, false = live preview
}

export interface ActionItem {
  id: string;                 // Short id or UUID
  task: string;               // Clear description of the task
  owner: string;              // "Speaker 2" or spoken name, else "Unassigned"
  deadline: string | null;    // "Friday" or null if none stated
  sourceTimestampMs: number | null;
}

export interface DecisionItem {
  id: string;
  statement: string;          // Explicit decision made
  sourceTimestampMs: number | null;
}

export interface MeetingNotes {
  summary: string;            // 2-4 concise sentences
  decisions: DecisionItem[];
  actionItems: ActionItem[];
  generatedAt: string;        // ISO-8601 UTC timestamp
}

export interface MeetingRecord {
  id: string;                 // Internal UUID
  shareSlug: string;          // 8-char public token (e.g., "k9x2m4p1")
  title: string;              // Default: "Meeting - Dec 4, 14:30"
  sourceMode: RecordingSource;
  status: MeetingStatus;
  startedAt: string;          // ISO-8601
  endedAt: string | null;     // ISO-8601
  durationSec: number;
  transcript: TranscriptLine[];
  notes: MeetingNotes | null;
}
