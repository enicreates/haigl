const { neon } = require('@neondatabase/serverless');

const { getUser } = require('./_session');

const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  const user = await getUser(req).catch(() => null);
  if (!user) return res.status(404).json({ error: 'Not found' });

  const diagnostics = {
    timestamp: new Date().toISOString(),
    url: req.url,
    method: req.method,
    headers: {
      host: req.headers.host,
      'user-agent': req.headers['user-agent'],
    },
    query: req.query,
    env: {
      hasDatabaseUrl: !!process.env.DATABASE_URL,
      hasCloudName: !!process.env.CLOUDINARY_CLOUD_NAME,
      hasCloudKey: !!process.env.CLOUDINARY_API_KEY,
      hasCloudSecret: !!process.env.CLOUDINARY_API_SECRET,
      customDomain: process.env.CUSTOM_DOMAIN || 'not set',
    }
  };

  // Try to fetch a test document
  try {
    if (sql) {
      const [row] = await sql`SELECT COUNT(*)::int AS total FROM links`;
      diagnostics.databaseConnection = 'OK';
      diagnostics.documentCount = row.total;
    } else {
      diagnostics.databaseConnection = 'SKIPPED - missing DATABASE_URL';
    }
  } catch (error) {
    diagnostics.databaseConnection = 'FAILED';
    console.error('Debug DB error:', error.message);
  }

  res.status(200).json(diagnostics);
};
