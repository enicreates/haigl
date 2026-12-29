const { neon } = require('@neondatabase/serverless');
const crypto = require('crypto');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const ffmpegPath = require('ffmpeg-static');
const { getUser, safeUrl } = require('./_session');
const r2 = require('./_r2');
const { download } = require('./_download');

const run = promisify(execFile);
const MAX_BYTES = 200 * 1024 * 1024; // input + output must fit in the function's temporary disk
const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const missing = ['DATABASE_URL', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_PUBLIC_URL']
    .filter(k => !process.env[k]);
  if (missing.length) {
    console.error('Missing environment variables:', missing.join(', '));
    return res.status(500).json({ error: 'Server configuration error' });
  }

  let dir;
  try {
    const user = await getUser(req);
    if (!user) return res.status(401).json({ error: 'Not signed in' });

    const { action, size, importUrl, key, overlayBase64, headline, websiteUrl, destination, mediaType, creativeType } = req.body;
    const owner = crypto.createHash('sha256').update(String(user.id)).digest('hex').slice(0, 16);
    const newKey = () => `incoming/${owner}/${crypto.randomBytes(16).toString('hex')}.mp4`;

    // 1a. Let the browser upload straight to R2
    if (action === 'sign') {
      if (!Number.isInteger(size) || size <= 0 || size > MAX_BYTES) return res.status(400).json({ error: 'Video must be under 200MB' });
      const uploadKey = newKey();
      return res.status(200).json({ success: true, key: uploadKey, uploadUrl: await r2.signPut(uploadKey, size) });
    }

    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'video-'));
    const input = path.join(dir, 'input');

    // 1b. Or download a pasted link into R2
    if (action === 'import') {
      try {
        await download(String(importUrl), input, MAX_BYTES);
        await checkCodec(input);
      } catch (error) {
        console.error('Import error:', error.message);
        return res.status(400).json({ error: 'Could not use that link. It must be a direct H.264 video file under 200MB.' });
      }
      const uploadKey = newKey();
      await r2.putFile(uploadKey, input, 'video/mp4');
      return res.status(200).json({ success: true, key: uploadKey, videoUrl: r2.publicUrl(uploadKey) });
    }

    // 2. Publish: optimise the video, make the images, save the link
    if (typeof key !== 'string' || !new RegExp(`^incoming/${owner}/[a-f0-9]{32}\\.mp4$`).test(key)) {
      return res.status(400).json({ error: 'No video provided' });
    }
    const adUrl = safeUrl(websiteUrl);
    if (!adUrl) return res.status(400).json({ error: 'Ad URL must start with http:// or https://' });
    const title = String(headline || '').trim().slice(0, 45).replace(/[\uD800-\uDBFF]$/, '') || 'Watch full video 👇🏾';
    if (typeof overlayBase64 !== 'string' || !overlayBase64.startsWith('data:image/png;base64,') || overlayBase64.length > 1000000) {
      return res.status(400).json({ error: 'Overlay missing. Refresh the page and try again.' });
    }

    await r2.getFile(key, input, MAX_BYTES);
    try {
      await checkCodec(input);
    } catch {
      return res.status(400).json({ error: 'This video is not H.264. Convert it to an H.264 MP4 and try again.' });
    }

    const [overlay, video, thumb, poster] = ['overlay.png', 'video.mp4', 'thumb.jpg', 'poster.jpg'].map(n => path.join(dir, n));
    await fs.writeFile(overlay, Buffer.from(overlayBase64.split(',')[1], 'base64'));

    // faststart puts the index at the front, so playback begins before the download ends
    await ffmpeg(['-i', input, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'copy', '-c:a', 'aac', '-movflags', '+faststart', video]);
    await ffmpeg(['-i', video, '-protocol_whitelist', 'file', '-i', overlay, '-filter_complex',
      '[0:v]scale=1200:628:force_original_aspect_ratio=increase,crop=1200:628,thumbnail=60[bg];[bg][1:v]overlay=0:0',
      '-frames:v', '1', '-q:v', '3', thumb]);
    // Clean first frame (no play button) shown instantly while the video loads
    await ffmpeg(['-i', video, '-vf', "scale='min(720,iw)':-2", '-frames:v', '1', '-q:v', '5', poster]);

    const name = crypto.randomBytes(16).toString('hex');
    const videoKey = `videos/${name}.mp4`;
    await Promise.all([
      r2.putFile(videoKey, video, 'video/mp4'),
      r2.putFile(`videos/${name}-poster.jpg`, poster, 'image/jpeg'),
      r2.putFile(`thumbs/${name}.jpg`, thumb, 'image/jpeg')
    ]);
    const videoUrl = r2.publicUrl(videoKey);
    const thumbnailUrl = r2.publicUrl(`thumbs/${name}.jpg`);

    const shortId = generateShortId();

    const docData = {
      shortId,
      userId: user.id,
      headline: title,
      description: '',
      websiteUrl: adUrl,
      videoUrl,
      thumbnailUrl,
      publicId: videoKey,
      destination: destination || 'website',
      mediaType: mediaType || 'single',
      creativeType: creativeType || 'Media',
      createdAt: new Date().toISOString(),
      clicks: 0
    };

    console.log('Saving to Neon:', shortId);
    const [doc] = await sql`
      INSERT INTO links (
        "shortId", "userId", "headline", "description", "websiteUrl", "videoUrl",
        "thumbnailUrl", "publicId", "destination", "mediaType", "creativeType",
        "createdAt", "clicks"
      ) VALUES (
        ${docData.shortId}, ${docData.userId}, ${docData.headline}, ${docData.description},
        ${docData.websiteUrl}, ${docData.videoUrl}, ${docData.thumbnailUrl}, ${docData.publicId},
        ${docData.destination}, ${docData.mediaType}, ${docData.creativeType},
        ${docData.createdAt}, ${docData.clicks}
      )
      RETURNING id
    `;

    console.log('Neon save success:', doc.id);

    const host = req.headers.host || '';
    const baseDomain = process.env.CUSTOM_DOMAIN
      ? `https://${process.env.CUSTOM_DOMAIN}`
      : `https://${host}`;

    const shortLink = `${baseDomain}/v/${shortId}`;

    res.status(200).json({
      success: true,
      shortId,
      shortLink,
      videoUrl,
      thumbnailUrl,
      documentId: doc.id
    });

    await r2.remove(key).catch(e => console.error('Cleanup failed:', e.message));

  } catch (error) {
    console.error('Upload error:', error.message, error.stack);
    res.status(500).json({ error: 'Upload failed' });
  } finally {
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
};

// "file" only: a crafted upload cannot make ffmpeg fetch URLs
const ffmpeg = (args) => run(ffmpegPath, ['-v', 'error', '-protocol_whitelist', 'file', ...args], { timeout: 45000 });

async function checkCodec(file) {
  // With no output file ffmpeg exits with an error but prints the stream details
  const info = await run(ffmpegPath, ['-hide_banner', '-protocol_whitelist', 'file', '-i', file])
    .then(r => r.stderr, e => e.stderr);
  if (!/Video: h264/.test(info)) throw new Error('NOT_H264');
}

function generateShortId() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  for (let i = 0; i < 9; i++) {
    id += chars.charAt(crypto.randomInt(chars.length));
  }
  return id;
}
