const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const fs = require('fs');
const { pipeline } = require('stream/promises');

const client = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY },
  // Without these, the AWS SDK adds checksums that break browser uploads to R2
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED'
});
const Bucket = process.env.R2_BUCKET;
const publicUrl = (key) => {
  let base = String(process.env.R2_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) base = `https://${base}`; // a bare domain would give broken links
  return `${base}/${key}`;
};

const signPut = (Key, size) => getSignedUrl(client,
  new PutObjectCommand({ Bucket, Key, ContentType: 'video/mp4', ContentLength: size }),
  { expiresIn: 900, signableHeaders: new Set(['content-type', 'content-length']) });

const putFile = (Key, file, ContentType) => client.send(new PutObjectCommand({
  Bucket, Key, ContentType,
  Body: fs.createReadStream(file), ContentLength: fs.statSync(file).size,
  CacheControl: 'public, max-age=31536000, immutable' // names are unique, so cache forever
}));

async function getFile(Key, file, maxBytes) {
  const obj = await client.send(new GetObjectCommand({ Bucket, Key }));
  if (obj.ContentLength > maxBytes) { obj.Body.destroy(); throw new Error('TOO_LARGE'); }
  await pipeline(obj.Body, fs.createWriteStream(file));
}

const remove = (Key) => client.send(new DeleteObjectCommand({ Bucket, Key }));

module.exports = { publicUrl, signPut, putFile, getFile, remove };
