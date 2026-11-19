const fs = require('node:fs/promises');
const path = require('node:path');
const {
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} = require('@aws-sdk/client-s3');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data'));
const R2_BUCKET = process.env.R2_BUCKET;
const R2_CONFIG = {
  accountId: process.env.R2_ACCOUNT_ID,
  accessKeyId: process.env.R2_ACCESS_KEY_ID,
  secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
};
const remoteStorage = Boolean(R2_BUCKET);

if (process.env.REQUIRE_R2_STORAGE === 'true' && !remoteStorage) {
  throw new Error('R2_BUCKET no está configurado');
}
if (remoteStorage && Object.values(R2_CONFIG).some((value) => !value)) {
  throw new Error('R2 requiere R2_ACCOUNT_ID, R2_ACCESS_KEY_ID y R2_SECRET_ACCESS_KEY');
}

const client = remoteStorage
  ? new S3Client({
    region: 'auto',
    endpoint: `https://${R2_CONFIG.accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: R2_CONFIG.accessKeyId,
      secretAccessKey: R2_CONFIG.secretAccessKey,
    },
  })
  : null;

function objectKey(filePath) {
  const absolutePath = path.resolve(filePath);
  const relativePath = path.relative(DATA_DIR, absolutePath);
  if (!relativePath || relativePath === '..' || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath)) {
    throw new Error(`La ruta de almacenamiento está fuera de DATA_DIR: ${filePath}`);
  }
  return relativePath.split(path.sep).join('/');
}

function contentType(filePath) {
  switch (path.extname(filePath).toLowerCase()) {
    case '.glb': return 'model/gltf-binary';
    case '.usdz': return 'model/vnd.usdz+zip';
    case '.png': return 'image/png';
    case '.jpg':
    case '.jpeg': return 'image/jpeg';
    default: return 'application/octet-stream';
  }
}

function missingObject(err) {
  return ['NoSuchKey', 'NotFound', '404'].includes(err.name) || err.$metadata?.httpStatusCode === 404;
}

async function mkdir(dir, options) {
  if (!remoteStorage) await fs.mkdir(dir, options);
}

async function writeFile(filePath, data) {
  if (!remoteStorage) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, data);
    return;
  }
  await client.send(new PutObjectCommand({
    Bucket: R2_BUCKET,
    Key: objectKey(filePath),
    Body: data,
    ContentType: contentType(filePath),
  }));
}

async function readFile(filePath) {
  if (!remoteStorage) return fs.readFile(filePath);
  try {
    const result = await client.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: objectKey(filePath) }));
    return Buffer.from(await result.Body.transformToByteArray());
  } catch (err) {
    if (missingObject(err)) err.code = 'ENOENT';
    throw err;
  }
}

async function getObject(filePath) {
  if (!remoteStorage) {
    return { Body: require('node:fs').createReadStream(filePath), ContentType: contentType(filePath) };
  }
  try {
    return await client.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: objectKey(filePath) }));
  } catch (err) {
    if (missingObject(err)) err.code = 'ENOENT';
    throw err;
  }
}

async function rename(fromPath, toPath) {
  if (!remoteStorage) return fs.rename(fromPath, toPath);
  const sourceKey = objectKey(fromPath);
  const targetKey = objectKey(toPath);
  try {
    await client.send(new CopyObjectCommand({
      Bucket: R2_BUCKET,
      CopySource: `${R2_BUCKET}/${sourceKey.split('/').map(encodeURIComponent).join('/')}`,
      Key: targetKey,
    }));
    await client.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: sourceKey }));
  } catch (err) {
    if (missingObject(err)) err.code = 'ENOENT';
    throw err;
  }
}

async function rm(filePath, { recursive = false, force = false } = {}) {
  if (!remoteStorage) return fs.rm(filePath, { recursive, force });
  const key = objectKey(filePath);
  if (!recursive) {
    await client.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: key }));
    return;
  }

  const prefix = `${key.replace(/\/+$/, '')}/`;
  let continuationToken;
  do {
    const page = await client.send(new ListObjectsV2Command({
      Bucket: R2_BUCKET,
      Prefix: prefix,
      ContinuationToken: continuationToken,
    }));
    const objects = (page.Contents || []).map(({ Key }) => ({ Key }));
    if (objects.length) {
      await client.send(new DeleteObjectsCommand({
        Bucket: R2_BUCKET,
        Delete: { Objects: objects, Quiet: true },
      }));
    }
    continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (continuationToken);
  if (!force) {
    const object = await client.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: key })).catch((err) => {
      if (!missingObject(err)) throw err;
      return null;
    });
    if (object) await client.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: key }));
  }
}

module.exports = {
  DATA_DIR,
  contentType,
  getObject,
  mkdir,
  objectKey,
  readFile,
  remoteStorage,
  rename,
  rm,
  writeFile,
};
