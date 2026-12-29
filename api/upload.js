const cloudinary = require('cloudinary').v2;
const { neon } = require('@neondatabase/serverless');
const crypto = require('crypto');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const ffmpegPath = require('ffmpeg-static');
const run = promisify(execFile);
const { getUser, safeUrl } = require('./_session');

function validateEnv() {
  const required = [
    'DATABASE_URL',
    'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'
  ];
  const missing = required.filter(k => !process.env[k]);
  if (missing.length > 0) {
    throw new Error(`Missing environment variables: ${missing.join(', ')}`);
  }
}

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true
});

const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    validateEnv();
  } catch (envError) {
    console.error('ENV ERROR:', envError.message);
    return res.status(500).json({ error: 'Server configuration error' });
  }

  try {
    const user = await getUser(req);
    if (!user) return res.status(401).json({ error: 'Not signed in' });

    const { videoBase64, importUrl, videoUrl: importedUrl, publicId: importedId, headline, websiteUrl, destination, mediaType, creativeType } = req.body;

    // Step 1 for pasted links: Cloudinary downloads the video itself
    if (importUrl) {
      const source = safeUrl(importUrl);
      if (!source) return res.status(400).json({ error: 'Video URL must start with http:// or https://' });
      try {
        const result = await uploadVideo(source);
        return res.status(200).json({ success: true, videoUrl: playableUrl(result), publicId: result.public_id });
      } catch (error) {
        console.error('Import error:', error.message);
        return res.status(400).json({ error: 'Could not download that video. Use a direct link to a video file.' });
      }
    }

    // An imported video must be one in your own Cloudinary account
    const imported = !videoBase64 && typeof importedUrl === 'string'
      && safeUrl(importedUrl).startsWith(`https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/video/upload/`)
      && /^bunnyhub\/videos\/[\w-]+$/.test(importedId);

    if (!videoBase64 && !imported) {
      return res.status(400).json({ error: 'No video provided' });
    }

    if (!imported && (typeof videoBase64 !== 'string' || !videoBase64.startsWith('data:video/'))) {
      return res.status(400).json({ error: 'Invalid video format. Must be base64 data URI.' });
    }

    const adUrl = safeUrl(websiteUrl);
    if (!adUrl) return res.status(400).json({ error: 'Ad URL must start with http:// or https://' });
    const title = String(headline || '').trim().slice(0, 45).replace(/[\uD800-\uDBFF]$/, '') || 'Watch full video 👇🏾';

    // Transparent PNG holding the play button + headline, drawn by the admin's browser
    // (so no server fonts are needed and emoji work). ffmpeg layers it on a video frame.
    const { overlayBase64 } = req.body;
    if (typeof overlayBase64 !== 'string' || !overlayBase64.startsWith('data:image/png;base64,') || overlayBase64.length > 1000000) {
      return res.status(400).json({ error: 'Overlay missing. Refresh the page and try again.' });
    }
    let videoBytes;
    if (imported) {
      const download = await fetch(safeUrl(importedUrl));
      if (!download.ok) return res.status(400).json({ error: 'Imported video is not ready. Try again.' });
      videoBytes = Buffer.from(await download.arrayBuffer());
    } else {
      videoBytes = Buffer.from(videoBase64.slice(videoBase64.indexOf(',') + 1), 'base64');
    }
    const jpeg = await makeThumbnail(videoBytes, overlayBase64);
    const thumb = await cloudinary.uploader.upload(`data:image/jpeg;base64,${jpeg.toString('base64')}`, { folder: 'bunnyhub/thumbs', resource_type: 'image' });
    const thumbnailUrl = thumb.secure_url;

    let videoUrl, publicId;
    if (imported) {
      videoUrl = safeUrl(importedUrl);
      publicId = importedId;
    } else {
      console.log('Starting Cloudinary upload...');
      const uploadResult = await uploadVideo(videoBase64);
      console.log('Cloudinary upload success:', uploadResult.public_id);
      videoUrl = playableUrl(uploadResult);
      publicId = uploadResult.public_id;
    }

    const shortId = generateShortId();

    const docData = {
      shortId,
      userId: user.id,
      headline: title,
      description: '',
      websiteUrl: adUrl,
      videoUrl,
      thumbnailUrl,
      publicId,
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

  } catch (error) {
    console.error('Upload error:', error.message, error.stack);
    res.status(500).json({ error: 'Upload failed' });
  }
};

// Accepts a base64 data URI or a remote http(s) URL
function uploadVideo(source) {
  return new Promise((resolve, reject) => {
    cloudinary.uploader.upload(source, {
      resource_type: 'video',
      folder: 'bunnyhub/videos',
      eager: [{ quality: 'auto:good', bit_rate: '2m', format: 'mp4', video_codec: 'h264' }],
      eager_async: false
    }, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    });
  });
}

// Prefer the H.264 MP4 version so MOV/HEVC uploads also play in browsers
const playableUrl = (result) => result.eager?.[0]?.secure_url || result.secure_url;

async function makeThumbnail(videoBytes, overlayData) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'thumb-'));
  const [video, overlay, out] = ['video', 'overlay.png', 'thumb.jpg'].map(n => path.join(dir, n));
  const bytes = (data) => Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
  try {
    await fs.writeFile(video, videoBytes);
    await fs.writeFile(overlay, bytes(overlayData));
    await run(ffmpegPath, [
      '-v', 'error',
      '-protocol_whitelist', 'file', '-i', video, // a crafted upload cannot make ffmpeg fetch URLs
      '-protocol_whitelist', 'file', '-i', overlay,
      // fill 1200x628, pick a representative frame from the first 60, add the overlay
      '-filter_complex', '[0:v]scale=1200:628:force_original_aspect_ratio=increase,crop=1200:628,thumbnail=60[bg];[bg][1:v]overlay=0:0',
      '-frames:v', '1', '-q:v', '3', out
    ], { timeout: 30000 });
    return await fs.readFile(out);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function generateShortId() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  for (let i = 0; i < 9; i++) {
    id += chars.charAt(crypto.randomInt(chars.length));
  }
  return id;
}
