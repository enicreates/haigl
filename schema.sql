CREATE TABLE IF NOT EXISTS links (
  "id"           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "shortId"      TEXT NOT NULL UNIQUE,
  "userId"       TEXT NOT NULL DEFAULT 'anonymous',
  "headline"     TEXT NOT NULL DEFAULT '',
  "description"  TEXT NOT NULL DEFAULT '',
  "websiteUrl"   TEXT NOT NULL DEFAULT '',
  "videoUrl"     TEXT NOT NULL,
  "thumbnailUrl" TEXT,
  "publicId"     TEXT,
  "destination"  TEXT DEFAULT 'website',
  "mediaType"    TEXT DEFAULT 'single',
  "creativeType" TEXT DEFAULT 'Media',
  "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT now(),
  "clicks"       INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS links_user_created_idx ON links ("userId", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS users (
  "id"           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  "email"        TEXT NOT NULL UNIQUE,
  "name"         TEXT NOT NULL DEFAULT '',
  "passwordHash" TEXT NOT NULL,
  "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  "tokenHash" TEXT PRIMARY KEY,
  "userId"    TEXT NOT NULL REFERENCES users("id") ON DELETE CASCADE,
  "expiresAt" TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS login_attempts (
  "key"     TEXT PRIMARY KEY,
  "count"   INTEGER NOT NULL DEFAULT 1,
  "resetAt" TIMESTAMPTZ NOT NULL DEFAULT now() + interval '15 minutes'
);
