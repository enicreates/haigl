// Goes in api/. GET = current user, POST = sign in, DELETE = sign out.
const crypto = require('crypto');
const { neon } = require('@neondatabase/serverless');
const { argon2Verify } = require('hash-wasm');

const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;

const COOKIE = 'bh_session';
const MAX_AGE = 60 * 60 * 24 * 30; // 30 days

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

function getToken(req) {
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)bh_session=([a-f0-9]{64})/);
  return match ? match[1] : null;
}

function setCookie(res, value, maxAge) {
  res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`);
}

// Stable @username built from the database name (max 15 chars, like X).
function makeUsername(u) {
  const base = String(u.name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
    .slice(0, 10).replace(/_+$/, '') || 'user';
  return `${base}_${sha256(String(u.id)).slice(0, 4)}`;
}

const publicUser = (u) => ({ $id: u.id, email: u.email, name: u.name, username: makeUsername(u) });

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!sql) return res.status(500).json({ error: 'Config error' });

  try {
    const token = getToken(req);

    if (req.method === 'GET') {
      if (!token) return res.status(401).json({ error: 'Not signed in' });
      const [user] = await sql`
        SELECT u.id, u.email, u.name FROM sessions s
        JOIN users u ON u.id = s."userId"
        WHERE s."tokenHash" = ${sha256(token)} AND s."expiresAt" > now()
      `;
      if (!user) return res.status(401).json({ error: 'Not signed in' });
      return res.status(200).json({ user: publicUser(user) });
    }

    if (req.method === 'POST') {
      const { email, password } = req.body || {};
      if (typeof email !== 'string' || typeof password !== 'string' || !email || !password || password.length > 256) {
        return res.status(400).json({ error: 'Email and password required' });
      }
      const normalized = email.trim().toLowerCase();
      const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      const key = sha256(`${normalized}|${ip}`);

      // Limit: 10 attempts per 15 minutes for each email + IP
      const [attempt] = await sql`
        INSERT INTO login_attempts ("key") VALUES (${key})
        ON CONFLICT ("key") DO UPDATE SET
          "count" = CASE WHEN login_attempts."resetAt" < now() THEN 1 ELSE login_attempts."count" + 1 END,
          "resetAt" = CASE WHEN login_attempts."resetAt" < now() THEN now() + interval '15 minutes' ELSE login_attempts."resetAt" END
        RETURNING "count"
      `;
      if (attempt.count > 10) return res.status(429).json({ error: 'Too many requests' });

      const [user] = await sql`SELECT * FROM users WHERE "email" = ${normalized}`;
      const valid = user ? await argon2Verify({ password, hash: user.passwordHash }) : false;
      if (!valid) return res.status(401).json({ error: 'Invalid email or password' });

      const newToken = crypto.randomBytes(32).toString('hex');
      await sql`DELETE FROM sessions WHERE "expiresAt" < now()`;
      await sql`DELETE FROM login_attempts WHERE "key" = ${key}`;
      await sql`
        INSERT INTO sessions ("tokenHash", "userId", "expiresAt")
        VALUES (${sha256(newToken)}, ${user.id}, now() + make_interval(secs => ${MAX_AGE}))
      `;
      setCookie(res, newToken, MAX_AGE);
      return res.status(200).json({ user: publicUser(user) });
    }

    if (req.method === 'DELETE') {
      if (token) await sql`DELETE FROM sessions WHERE "tokenHash" = ${sha256(token)}`;
      setCookie(res, '', 0);
      return res.status(200).json({ success: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    console.error('Auth error:', error.message);
    return res.status(500).json({ error: 'Authentication failed' });
  }
};
