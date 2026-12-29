const { neon } = require('@neondatabase/serverless');

const { safeUrl } = require('./_session');

const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;

module.exports = async (req, res) => {
  let shortId = req.query.shortId;
  if (!shortId && req.url) {
    const match = req.url.match(/\/embed\/([a-zA-Z0-9_-]+)/);
    if (match) shortId = match[1];
  }

  if (!shortId) return res.status(400).send('Missing ID');
  if (!sql) return res.status(500).send('Config error');

  try {
    const rows = await sql`SELECT * FROM links WHERE "shortId" = ${shortId} LIMIT 1`;
    if (rows.length === 0) return res.status(404).send('Not found');

    const doc = rows[0];
    const { headline, videoUrl, thumbnailUrl, websiteUrl } = doc;

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>${escapeHtml(headline || 'Video')}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { background: #000; display: flex; align-items: center; justify-content: center; min-height: 100vh; font-family: -apple-system, sans-serif; }
    .video-container { width: 100%; max-width: 480px; position: relative; }
    video { width: 100%; height: auto; display: block; border-radius: 12px; }
    .click-overlay { position: absolute; bottom: 0; left: 0; right: 0; height: 55%; cursor: pointer; z-index: 10; }
    .cta-banner { position: absolute; bottom: 12px; left: 12px; right: 12px; background: rgba(0,0,0,0.7); backdrop-filter: blur(8px); color: #fff; padding: 10px 14px; border-radius: 8px; font-size: 13px; display: flex; align-items: center; justify-content: space-between; z-index: 5; pointer-events: none; }
  </style>
</head>
<body>
  <div class="video-container">
    <video id="player" poster="${escapeHtml(thumbnailUrl)}" controls autoplay muted playsinline style="width:100%;">
      <source src="${escapeHtml(videoUrl)}" type="video/mp4">
    </video>
    <a href="${escapeHtml(safeUrl(websiteUrl) || '#')}" target="_blank" rel="noopener noreferrer" class="click-overlay" title="Visit website"></a>
    <div class="cta-banner">
      <span>🔗 ${escapeHtml(websiteUrl || 'bunnyhub.cc')}</span>
      <span style="opacity:0.7;font-size:11px;">Tap below to visit</span>
    </div>
  </div>
  <script>
    document.getElementById('player').play().catch(function(){});
  </script>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(200).send(html);

  } catch (error) {
    console.error('Embed error:', error);
    res.status(500).send('Error');
  }
};

function escapeHtml(text) {
  if (!text) return '';
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}
