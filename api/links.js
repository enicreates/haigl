const { neon } = require('@neondatabase/serverless');

const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;

module.exports = async (req, res) => {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { userId } = req.query;
  if (!userId) {
    return res.status(400).json({ error: 'Missing userId' });
  }

  try {
    const rows = await sql`
      SELECT *, id AS "$id", "createdAt" AS "$createdAt"
      FROM links
      WHERE "userId" = ${userId}
      ORDER BY "createdAt" DESC
      LIMIT 50
    `;

    res.status(200).json({
      success: true,
      links: rows
    });
  } catch (error) {
    console.error('Links fetch error:', error.message);
    res.status(500).json({ error: error.message });
  }
};
