const { S3Client } = require('@aws-sdk/client-s3');

const REQUIRED_KEYS = [
  'SUPABASE_S3_ENDPOINT',
  'SUPABASE_S3_REGION',
  'SUPABASE_S3_ACCESS_KEY_ID',
  'SUPABASE_S3_SECRET_ACCESS_KEY',
  'SUPABASE_S3_BUCKET',
];

function readS3Config(env = process.env) {
  const provided = REQUIRED_KEYS.filter((key) => env[key]);
  if (!provided.length) {
    if (env.REQUIRE_S3_STORAGE === 'true') {
      throw new Error('SUPABASE_S3_BUCKET no está configurado');
    }
    return null;
  }

  const missing = REQUIRED_KEYS.filter((key) => !env[key]);
  if (missing.length) throw new Error(`Faltan variables S3: ${missing.join(', ')}`);

  let endpoint;
  try {
    endpoint = new URL(env.SUPABASE_S3_ENDPOINT);
  } catch {
    throw new Error('SUPABASE_S3_ENDPOINT no es una URL válida');
  }
  if (!['https:', 'http:'].includes(endpoint.protocol)) {
    throw new Error('SUPABASE_S3_ENDPOINT debe usar HTTP o HTTPS');
  }

  return {
    endpoint: endpoint.toString().replace(/\/$/, ''),
    region: env.SUPABASE_S3_REGION,
    accessKeyId: env.SUPABASE_S3_ACCESS_KEY_ID,
    secretAccessKey: env.SUPABASE_S3_SECRET_ACCESS_KEY,
    bucket: env.SUPABASE_S3_BUCKET,
  };
}

function createS3Client(config) {
  return new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
}

module.exports = { createS3Client, readS3Config };
