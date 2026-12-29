const cloudinary = require('cloudinary').v2;
const { neon } = require('@neondatabase/serverless');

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
    return res.status(500).json({ error: envError.message });
  }

  try {
    const { videoBase64, headline, description, websiteUrl, postText, userId, destination, mediaType, creativeType } = req.body;

    if (!videoBase64) {
      return res.status(400).json({ error: 'No video provided' });
    }

    if (!videoBase64.startsWith('data:video/')) {
      return res.status(400).json({ error: 'Invalid video format. Must be base64 data URI.' });
    }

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

    const videoUrl = uploadResult.secure_url;
    const publicId = uploadResult.public_id;

    // Generate thumbnail with BURNED IN text to mimic native Twitter UI
    const thumbnailUrl = cloudinary.url(publicId, {
      resource_type: 'video',
      secure: true,
      transformation: [
        { width: 1200, height: 628, crop: 'fill', gravity: 'auto' }, // Base image
        // Add a dark gradient at the bottom for readability
        { effect: "gradient_fade:y_1.0,b_black", height: 200, y: "bottom", crop: "crop" },
        // Add "Watch full video 👇" text overlay
        { 
          overlay: { font_family: "Arial", font_size: 35, font_weight: "bold", text: "Watch full video %F0%9F%91%87" },
          color: "white", gravity: "south_west", x: 40, y: 40 
        }
      ],
      format: 'jpg',
      quality: 'auto:good'
    });

    const shortId = generateShortId();

    const docData = {
      shortId,
      userId: userId || 'anonymous',
      headline: headline || '',
      description: description || postText || '',
      websiteUrl: websiteUrl || '',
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
    res.status(500).json({ error: error.message || 'Upload failed' });
  }
};

function generateShortId() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  for (let i = 0; i < 7; i++) {
    id += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return id;
}
