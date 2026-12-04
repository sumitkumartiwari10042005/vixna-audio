**# Vinxa Web

A zero-install, browser-based live meeting recorder and AI notetaker. Capture microphone audio, shared browser tab audio (Google Meet, Teams, YouTube), or both simultaneously—stream live diarized transcripts in under 2 seconds, and generate structured AI meeting notes with a public read-only share link and QR code.

---

## Features

- **Zero-Install Audio Capture:** Record from **Mic**, **Browser Tab**, or **Tab + Mic** simultaneously in Desktop Chrome or Edge using `getUserMedia`, `getDisplayMedia`, and a 16kHz `AudioWorklet` PCM mixer.
- **Real-Time Diarized Transcription:** Streams raw 16kHz mono `linear16` PCM chunks over WebSocket to **AssemblyAI** for `< 2s` live transcripts with speaker labels (`Speaker 1`, `Speaker 2`) and `MM:SS` timestamps.
- **Instant AI Meeting Notes:** On Stop, **Gemini (`gemini-3.5-flash-lite`)** generates strict JSON notes containing a concise **Summary**, **Decisions**, and **Action Items** (with owner & deadline).
- **Public Read-Only Sharing:** Persists the meeting to PostgreSQL (Supabase) and generates an 8-character read-only link (`/notes/:shareSlug`) + QR code with zero login required.

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Frontend** | Next.js (App Router), TypeScript, Tailwind CSS, Web Audio API (`AudioWorklet`) |
| **Backend** | Node.js, TypeScript, Express, `ws` (REST + WebSocket on a single port) |
| **Streaming STT** | AssemblyAI Realtime WebSocket (`16kHz`, mono, `linear16`) |
| **LLM (Notes)** | Google Gemini (`gemini-3.5-flash-lite`, strict JSON mode) |
| **Database** | PostgreSQL (Supabase Session Pooler, single `meetings` table with `JSONB`) |
| **Deployment** | Vercel (Frontend) + Render (Backend) |

---

## Project Structure

```text
vinxa-web/
├── frontend/
│   ├── .env.local
│   ├── public/
│   │   └── pcm-processor.js            # Plain JS AudioWorklet (Float32 -> Int16 PCM)
│   └── src/
│       ├── types.ts                    # Shared contract interfaces
│       ├── lib/audio.ts                # Mic/Tab capture, AudioContext mixer, WS binary sender
│       ├── components/
│       │   ├── NotesView.tsx           # Summary, Decisions, Action Items, Transcript viewer
│       │   └── ShareCard.tsx           # Copy Link + QR Code
│       └── app/
│           ├── page.tsx                # Live recorder + streaming transcript UI
│           └── notes/[shareSlug]/page.tsx  # Public read-only notes page
│
└── backend/
    ├── .env
    ├── scripts/
    │   ├── check-keys.ts               # Verifies STT, LLM, and DB connectivity
    │   └── smoke.ts                    # End-to-end WS + REST smoke test
    └── src/
        ├── types.ts                    # Shared contract interfaces
        ├── index.ts                    # Express REST + /ws/stream WebSocket server
        ├── db.ts                       # Single-table Postgres queries
        ├── stt.ts                      # AssemblyAI WebSocket streaming bridge
        └── llm.ts                      # Gemini strict JSON notes generator + fallback
```

---

## Environment Variables

### Backend (`backend/.env`)

```env
NODE_ENV=development
PORT=4000
CORS_ORIGIN=http://localhost:3000
DATABASE_URL=postgresql://postgres.[PROJECT-REF]:[PASSWORD]@aws-0-xxx.pooler.supabase.com:5432/postgres
STT_PROVIDER=assemblyai
STT_API_KEY=your_assemblyai_api_key
LLM_PROVIDER=gemini
LLM_API_KEY=your_gemini_api_key
LLM_MODEL=gemini-3.5-flash-lite
```

> **Note:** Use Supabase's **Session pooler** URI (`pooler.supabase.com:5432`) for IPv4 compatibility on Render. Never commit `.env` files to Git.

### Frontend (`frontend/.env.local`)

```env
NEXT_PUBLIC_API_BASE_URL=http://localhost:4000
NEXT_PUBLIC_WS_BASE_URL=ws://localhost:4000
NEXT_PUBLIC_APP_BASE_URL=http://localhost:3000
```

---

## Database Setup

Run this once in your Supabase SQL Editor:

```sql
CREATE TABLE IF NOT EXISTS meetings (
  id              UUID PRIMARY KEY,
  share_slug      VARCHAR(16) UNIQUE NOT NULL,
  title           VARCHAR(255) NOT NULL,
  source_mode     VARCHAR(20) NOT NULL,
  status          VARCHAR(20) NOT NULL,
  started_at      TIMESTAMPTZ NOT NULL,
  ended_at        TIMESTAMPTZ,
  duration_sec    INTEGER DEFAULT 0,
  transcript_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  notes_json      JSONB,
  created_at      TIMESTAMPTZ DEFAULT NOW()
);
```

---

## Local Development

### 1. Start the Backend

```bash
cd backend
npm install
npm run check   # Verify AssemblyAI, Gemini, and Supabase keys
npm run dev     # Starts HTTP + WS server on http://localhost:4000
```

In a second terminal, run the smoke test:

```bash
npm run smoke
```

### 2. Start the Frontend

```bash
cd frontend
npm install
npm run dev     # Starts Next.js on http://localhost:3000
```

---

## API & WebSocket Reference

### REST Endpoints

- `GET /api/health` — Server health check.
- `GET /api/notes/:shareSlug` — Returns the public read-only `MeetingRecord` (transcript + AI notes).

### WebSocket (`/ws/stream`)

- **Client $\rightarrow$ Server:**
  - `session.start` (`{ title?, sourceMode }`)
  - Raw binary `Int16Array` PCM frames (`16kHz`, mono, `linear16`, every `250ms`)
  - `session.stop` (`{ durationSec }`)
- **Server $\rightarrow$ Client:**
  - `session.started` (`{ meetingId, shareSlug, startedAt }`)
  - `transcript.update` (`{ type: "interim" | "final", line }`)
  - `session.processing` (`{ meetingId, message }`)
  - `session.completed` (`{ meetingId, shareSlug, shareUrl, notes }`)
  - `session.error` (`{ code, message, recoverable }`)

---

## Production Deployment

1. **Backend (Render):**
   - Deploy `backend/` as a Node Web Service.
   - Add all `.env` variables in Render's dashboard, setting `NODE_ENV=production` and `CORS_ORIGIN=https://your-app.vercel.app` (no trailing slash).
2. **Frontend (Vercel):**
   - Deploy `frontend/` to Vercel.
   - Set `NEXT_PUBLIC_API_BASE_URL=https://your-backend.onrender.com`, `NEXT_PUBLIC_WS_BASE_URL=wss://your-backend.onrender.com`, and `NEXT_PUBLIC_APP_BASE_URL=https://your-app.vercel.app`.
3. **Verify:** Open the live HTTPS URL in Desktop Chrome and Edge (HTTPS is required for `getDisplayMedia` outside `localhost`).**
