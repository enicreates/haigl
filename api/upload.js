const cloudinary = require('cloudinary').v2;
const { neon } = require('@neondatabase/serverless');
const crypto = require('crypto');
const { getUser, safeUrl } = require('./_session');

// Play button image, stored once in your Cloudinary account and layered onto thumbnails
const PLAY_ID = 'bunnyhub_play_button';
const PLAY_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><circle cx="100" cy="100" r="92" fill="#000" fill-opacity=".65" stroke="#fff" stroke-width="8"/><path d="M78 58L148 100L78 142Z" fill="#fff"/></svg>';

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

    const { videoBase64, headline, websiteUrl, destination, mediaType, creativeType } = req.body;

    if (!videoBase64) {
      return res.status(400).json({ error: 'No video provided' });
    }

    if (typeof videoBase64 !== 'string' || !videoBase64.startsWith('data:video/')) {
      return res.status(400).json({ error: 'Invalid video format. Must be base64 data URI.' });
    }

    const adUrl = safeUrl(websiteUrl);
    if (!adUrl) return res.status(400).json({ error: 'Ad URL must start with http:// or https://' });
    const title = String(headline || '').trim().slice(0, 45).replace(/[\uD800-\uDBFF]$/, '') || 'Watch full video';

    await cloudinary.uploader.upload(
      `data:image/svg+xml;base64,${Buffer.from(PLAY_SVG).toString('base64')}`,
      { public_id: PLAY_ID, overwrite: false, format: 'png' }
    );

    console.log('Starting Cloudinary upload...');
    const uploadResult = await new Promise((resolve, reject) => {
      cloudinary.uploader.upload(videoBase64, {
        resource_type: 'video',
        folder: 'bunnyhub/videos',
        eager: [
          {
            quality: 'auto:good',
            bit_rate: '2m',
            format: 'mp4',
            video_codec: 'h264'
          },
          {
            width: 1200,
            height: 628,
            crop: 'fill',
            gravity: 'auto',
            format: 'jpg',
            quality: 'auto:good',
            secure: true
          }
        ],
        eager_async: false
      }, (error, result) => {
        if (error) reject(error);
        else resolve(result);
      });
    });

    console.log('Cloudinary upload success:', uploadResult.public_id);

    // Prefer the H.264 MP4 version so MOV/HEVC uploads also play in browsers
    const videoUrl = uploadResult.eager?.[0]?.secure_url || uploadResult.secure_url;
    const publicId = uploadResult.public_id;

    // Thumbnail: copy one still frame out of the video and save it as a separate IMAGE,
    // so the play button and headline are never applied to anything video-based.
    const isImage = (r) => r.ok && (r.headers.get('content-type') || '').startsWith('image/');
    let frameData = '';
    for (const offset of ['auto', '0']) {
      const frameUrl = cloudinary.url(publicId, {
        resource_type: 'video', secure: true, format: 'jpg',
        transformation: [{ start_offset: offset }]
      });
      const r = await fetch(frameUrl);
      if (isImage(r)) {
        frameData = `data:image/jpeg;base64,${Buffer.from(await r.arrayBuffer()).toString('base64')}`;
        break;
      }
      console.error('Frame failed:', r.status, r.headers.get('content-type'), r.headers.get('x-cld-error'), frameUrl);
    }
    if (!frameData) throw new Error('Could not extract a frame from the video');
    const frameImage = await cloudinary.uploader.upload(frameData, { folder: 'bunnyhub/thumbs', resource_type: 'image' });
    const frame = { width: 1200, height: 628, crop: 'fill', gravity: 'center' };

    // Cloudinary's text layer can't draw emoji, so leave them off the image only
    const imageText = title
      .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200D\uFE0F\u20E3]/gu, '')
      .trim() || 'Watch full video';
    const playLayer = [
      { overlay: PLAY_ID, width: 170, crop: 'scale' },
      { flags: 'layer_apply', gravity: 'center' }
    ];
    const textLayer = [
      {
        overlay: { font_family: 'Arial', font_size: 52, font_weight: 'bold', text: imageText },
        color: 'white', background: '#000000b3', width: 1100, crop: 'fit'
      },
      { flags: 'layer_apply', gravity: 'south', y: 100 }
    ];
    const buildThumb = (layers) => cloudinary.url(frameImage.public_id, {
      resource_type: 'image', secure: true, format: 'jpg', version: frameImage.version,
      transformation: [frame, ...layers, { quality: 'auto:good' }]
    });

    // Request each image now: this pre-generates it for X and catches errors.
    // If the headline layer fails, keep the play button; then fall back to the plain frame.
    let thumbnailUrl = '';
    for (const layers of [[...playLayer, ...textLayer], playLayer, []]) {
      const candidate = buildThumb(layers);
      const check = await fetch(candidate);
      if (isImage(check)) { thumbnailUrl = candidate; break; }
      console.error('Thumbnail failed:', check.status, check.headers.get('x-cld-error'), candidate);
    }
    if (!thumbnailUrl) throw new Error('Thumbnail generation failed');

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

function generateShortId() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  for (let i = 0; i < 9; i++) {
    id += chars.charAt(crypto.randomInt(chars.length));
  }
  return id;
}
