const { neon } = require('@neondatabase/serverless');

const { safeUrl } = require('./_session');

const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;

function getBaseDomain(req) {
  const host = req.headers.host || '';
  return process.env.CUSTOM_DOMAIN ? `https://${process.env.CUSTOM_DOMAIN}` : `https://${host}`;
}

module.exports = async (req, res) => {
  let shortId = req.query.shortId;
  if (!shortId && req.url) {
    const match = req.url.match(/\/v\/([a-zA-Z0-9_-]+)/);
    if (match) shortId = match[1];
  }

  const baseDomain = getBaseDomain(req);

  // 1. ADD CACHE-CONTROL SO VERCEL NEVER CACHES REDIRECTS!
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 's-maxage=0, no-store, no-cache, must-revalidate, proxy-revalidate');
  
  if (!sql) {
    return res.status(500).send('<!DOCTYPE html><html><head><title>Error</title></head><body>Config error</body></html>');
  }

  if (!shortId) {
    return res.status(400).send('<!DOCTYPE html><html><head><title>Error</title></head><body>Missing ID</body></html>');
  }

  try {
    const rows = await sql`SELECT * FROM links WHERE "shortId" = ${shortId} LIMIT 1`;

    if (rows.length === 0) {
      return res.status(404).send('<!DOCTYPE html><html><head><title>Not Found</title></head><body>Link not found</body></html>');
    }

    const doc = rows[0];
    const cardTitle = escapeHtml(doc.headline || 'Watch full video');
    const cardDesc = escapeHtml(doc.description || 'Tap to watch');
    const image = escapeHtml(safeUrl(doc.thumbnailUrl));
    const video = escapeHtml(safeUrl(doc.videoUrl));
    const pageUrl = escapeHtml(`${baseDomain}/v/${doc.shortId}`);
    // JSON for inline script; "<" is escaped so it cannot close the script tag
    const adUrl = JSON.stringify(safeUrl(doc.websiteUrl)).replace(/</g, '\\u003c');

    // R2 videos have a matching poster; older Cloudinary links do not
    const mediaBase = String(process.env.R2_PUBLIC_URL || '').replace(/\/+$/, '');
    const isR2 = mediaBase && String(doc.videoUrl).startsWith(mediaBase + '/videos/');
    const poster = isR2 ? video.replace(/\.mp4$/, '-poster.jpg') : '';
    const mediaOrigin = escapeHtml(video ? new URL(doc.videoUrl).origin : '');
    // Served from Vercel's edge cache, so most visitors skip the database
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300, stale-while-revalidate=300');

    // Crawlers and people get the same page: meta tags for the card, video for the visitor
    return res.status(200).send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${cardTitle}</title>
  <meta name="description" content="${cardDesc}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:site" content="@kenzbrandt">
  <meta name="twitter:title" content="${cardTitle}">
  <meta name="twitter:description" content="${cardDesc}">
  <meta name="twitter:image" content="${image}">
  <meta name="twitter:image:alt" content="${cardTitle}">
  <meta property="og:site_name" content="haign">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${pageUrl}">
  <meta property="og:title" content="${cardTitle}">
  <meta property="og:description" content="${cardDesc}">
  <meta property="og:image" content="${image}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="628">
  <link rel="preconnect" href="${mediaOrigin}">
  <link rel="preload" as="image" href="${poster}" fetchpriority="high">
  <style>
    html,body{margin:0;height:100%;background:#000;font-family:-apple-system,sans-serif}
    video{width:100%;height:100%;object-fit:contain}
    #tap{position:fixed;inset:0;border:0;background:transparent;display:flex;align-items:flex-end;justify-content:center;padding:0 16px calc(32px + env(safe-area-inset-bottom));cursor:pointer}
    #tap span{background:rgba(0,0,0,.75);color:#fff;font-size:18px;font-weight:700;padding:14px 22px;border-radius:999px}
  </style>
</head>
<body>
  <video id="v" src="${video}" poster="${poster}" autoplay muted playsinline controls preload="auto"></video>
  <button id="tap"><span>${cardTitle} 🔊</span></button>
  <script>
    var v = document.getElementById('v'), tap = document.getElementById('tap');
    var ad = ${adUrl}, key = 'bh:' + location.pathname;
    function get(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
    function set(k, x) { try { sessionStorage.setItem(k, x); } catch (e) {} }
    function play() { v.play().catch(function () {}); }

    // Returning from the ad: resume where the visitor left off, without showing it again
    if (get(key)) {
      tap.remove();
      v.addEventListener('loadedmetadata', function () { v.currentTime = Number(get(key + ':t')) || 0; });
    }
    play();
    window.addEventListener('pageshow', function (e) { if (e.persisted) play(); });

    tap.addEventListener('click', function () {
      tap.remove();
      v.muted = false;
      play();
      if (!ad || get(key)) return;
      set(key, '1');
      set(key + ':t', v.currentTime);
      var inApp = /Twitter|FBAN|FBAV|Instagram/i.test(navigator.userAgent) || document.referrer.indexOf('//t.co/') > -1;
      if (!inApp) {
        var win = window.open(ad, '_blank');
        if (win) { try { win.opener = null; win.blur(); window.focus(); } catch (e) {} return; }
      }
      // In-app browsers: open in the same view so the Back button returns to the video
      location.assign(ad);
    });
  </script>
</body>
</html>`);

  } catch (error) {
    console.error('Bot handler error:', error);
    res.status(500).send('<!DOCTYPE html><html><head><title>Error</title></head><body>Server Error</body></html>');
  }
};

function escapeHtml(text) {
  if (!text) return '';
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}
