const { neon } = require('@neondatabase/serverless');

const { getUser } = require('./_session');

const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;

module.exports = async (req, res) => {
  if (!['GET', 'DELETE'].includes(req.method)) {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  res.setHeader('Cache-Control', 'no-store');

  try {
    const user = await getUser(req);
    if (!user) return res.status(401).json({ error: 'Not signed in' });

    if (req.method === 'DELETE') {
      // Only the owner's own link can be deleted
      const deleted = await sql`
        DELETE FROM links WHERE "shortId" = ${String(req.query.shortId || '')} AND "userId" = ${user.id}
        RETURNING "shortId"
      `;
      if (!deleted.length) return res.status(404).json({ error: 'Link not found' });
      return res.status(200).json({ success: true });
    }

    const rows = await sql`
      SELECT *, id AS "$id", "createdAt" AS "$createdAt"
      FROM links
      WHERE "userId" = ${user.id}
      ORDER BY "createdAt" DESC
      LIMIT 50
    `;

    res.status(200).json({
      success: true,
      links: rows
    });
  } catch (error) {
    console.error('Links fetch error:', error.message);
    res.status(500).json({ error: 'Could not load links' });
  }
};
