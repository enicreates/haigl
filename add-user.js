// Create a user or reset a password. Run locally; do not deploy.
// DATABASE_URL=... node add-user.js email@example.com "password" "Name"
const crypto = require('crypto');
const { neon } = require('@neondatabase/serverless');
const { argon2id } = require('hash-wasm');

const [email, password, name = ''] = process.argv.slice(2);
if (!email || !password || password.length < 8) {
  console.error('Usage: node add-user.js <email> <password, 8+ characters> [name]');
  process.exit(1);
}

(async () => {
  const sql = neon(process.env.DATABASE_URL);
  const hash = await argon2id({
    password, salt: crypto.randomBytes(16),
    memorySize: 19456, iterations: 2, parallelism: 1, hashLength: 32, outputType: 'encoded'
  });
  const [user] = await sql`
    INSERT INTO users ("email", "name", "passwordHash")
    VALUES (${email.trim().toLowerCase()}, ${name}, ${hash})
    ON CONFLICT ("email") DO UPDATE SET "passwordHash" = EXCLUDED."passwordHash"
    RETURNING id
  `;
  await sql`DELETE FROM sessions WHERE "userId" = ${user.id}`;
  console.log('Saved user', email);
})().catch((e) => { console.error(e.message); process.exit(1); });
