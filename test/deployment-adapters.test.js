const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createPostgresDatabase, postgresQuery } = require('../server/db');
const { DATA_DIR, contentType, objectKey } = require('../server/services/storage');
const { readS3Config } = require('../server/services/s3-client');

test('PostgreSQL adapter converts placeholders and SQLite timestamps', async () => {
  const calls = [];
  const database = createPostgresDatabase({
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: [{ id: 17 }], rowCount: 1 };
    },
  });

  const result = await database.prepare(
    "INSERT INTO reviews (dish_id, created_at) VALUES (?, datetime('now'))",
  ).run(4);
  assert.deepEqual(result, { lastInsertRowid: 17, changes: 1 });
  assert.deepEqual(calls[0], {
    sql: 'INSERT INTO reviews (dish_id, created_at) VALUES ($1, CURRENT_TIMESTAMP::text) RETURNING id',
    values: [4],
  });
  assert.equal(postgresQuery('SELECT * FROM dishes WHERE id = ? AND status = ?'), 'SELECT * FROM dishes WHERE id = $1 AND status = $2');
});

test('S3 object keys stay inside DATA_DIR and retain model content types', () => {
  assert.equal(objectKey(path.join(DATA_DIR, 'dishes', '12', 'model.glb')), 'dishes/12/model.glb');
  assert.throws(() => objectKey(path.resolve(DATA_DIR, '..', 'outside.txt')), /fuera de DATA_DIR/);
  assert.equal(contentType('model.glb'), 'model/gltf-binary');
  assert.equal(contentType('model.usdz'), 'model/vnd.usdz+zip');
});

test('Supabase S3 config requires its endpoint, region, credentials, and bucket', () => {
  assert.equal(readS3Config({}), null);
  assert.throws(() => readS3Config({ REQUIRE_S3_STORAGE: 'true' }), /SUPABASE_S3_BUCKET/);
  assert.throws(() => readS3Config({ SUPABASE_S3_BUCKET: 'menu-media' }), /Faltan variables S3/);

  assert.deepEqual(readS3Config({
    SUPABASE_S3_ENDPOINT: 'https://project.storage.supabase.co/storage/v1/s3',
    SUPABASE_S3_REGION: 'us-east-1',
    SUPABASE_S3_ACCESS_KEY_ID: 'access-key',
    SUPABASE_S3_SECRET_ACCESS_KEY: 'secret-key',
    SUPABASE_S3_BUCKET: 'menu-media',
  }), {
    endpoint: 'https://project.storage.supabase.co/storage/v1/s3',
    region: 'us-east-1',
    accessKeyId: 'access-key',
    secretAccessKey: 'secret-key',
    bucket: 'menu-media',
  });
});
