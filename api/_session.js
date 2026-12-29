// Shared helpers (files starting with _ are not exposed as routes on Vercel).
const crypto = require('crypto');
const { neon } = require('@neondatabase/serverless');

const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;

async function getUser(req) {
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)bh_session=([a-f0-9]{64})/);
  if (!match || !sql) return null;
  const hash = crypto.createHash('sha256').update(match[1]).digest('hex');
  const [user] = await sql`
    SELECT u.id, u.email, u.name FROM sessions s
    JOIN users u ON u.id = s."userId"
    WHERE s."tokenHash" = ${hash} AND s."expiresAt" > now()`;
  return user || null;
}

// Returns a normalised http(s) URL, or '' for anything else (blocks javascript:, data:, etc.)
function safeUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
}

module.exports = { getUser, safeUrl };
