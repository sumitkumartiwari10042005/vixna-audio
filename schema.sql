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
