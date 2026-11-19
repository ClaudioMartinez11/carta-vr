const fs = require('node:fs/promises');
const path = require('node:path');
const Database = require('better-sqlite3');
const { PutObjectCommand } = require('@aws-sdk/client-s3');
const { DB_PATH, openPostgresPool } = require('../server/db');
const { createS3Client, readS3Config } = require('../server/services/s3-client');

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const REMOTE_DATA_DIR = process.env.DATA_DIR || '/tmp/carta-vr';
const FILE_COLUMNS = ['photo_path', 'texture_path', 'glb_path', 'usdz_path'];
const dishColumns = [
  'id', 'restaurant_id', 'name', 'description', 'price', 'category', 'plate_diameter_cm',
  'photo_path', 'texture_path', 'glb_path', 'usdz_path', 'status', 'created_at', 'updated_at',
  'real_height_cm', 'is_pizza',
];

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

function localFilePath(filePath) {
  const resolved = path.resolve(path.isAbsolute(filePath) ? filePath : path.join(DATA_DIR, filePath));
  const relative = path.relative(DATA_DIR, resolved);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`La ruta del archivo está fuera de data/: ${filePath}`);
  }
  return { resolved, relative };
}

function remoteFilePath(relative) {
  return path.posix.join(REMOTE_DATA_DIR.replace(/\\/g, '/'), ...relative.split(path.sep));
}

function readLocalMenu() {
  const db = new Database(process.env.LOCAL_DB_PATH || DB_PATH, { readonly: true, fileMustExist: true });
  try {
    const restaurants = db.prepare('SELECT id, slug, name, created_at FROM restaurants ORDER BY id').all();
    const dishes = db.prepare("SELECT * FROM dishes WHERE status = 'published' ORDER BY id").all();
    return { restaurants, dishes };
  } finally {
    db.close();
  }
}

function collectFiles(dishes) {
  const files = new Map();
  for (const dish of dishes) {
    for (const column of FILE_COLUMNS) {
      if (!dish[column]) continue;
      const { resolved, relative } = localFilePath(dish[column]);
      files.set(relative, resolved);
    }
  }
  return files;
}

function remoteDish(dish) {
  const result = { ...dish };
  for (const column of FILE_COLUMNS) {
    if (!dish[column]) continue;
    const { relative } = localFilePath(dish[column]);
    result[column] = remoteFilePath(relative);
  }
  return result;
}

async function uploadFiles(client, bucket, files) {
  for (const [relative, filePath] of files) {
    const body = await fs.readFile(filePath);
    await client.send(new PutObjectCommand({
      Bucket: bucket,
      Key: relative.split(path.sep).join('/'),
      Body: body,
      ContentType: contentType(filePath),
    }));
    console.log(`Subido: ${relative} (${body.length} bytes)`);
  }
}

async function writeRows(pool, { restaurants, dishes }) {
  const connection = await pool.connect();
  try {
    await connection.query('BEGIN');
    const restaurantIds = new Map();
    for (const restaurant of restaurants) {
      const existing = await connection.query('SELECT id FROM restaurants WHERE slug = $1', [restaurant.slug]);
      let id;
      if (existing.rowCount) {
        id = existing.rows[0].id;
        await connection.query('UPDATE restaurants SET name = $1 WHERE id = $2', [restaurant.name, id]);
      } else {
        const inserted = await connection.query(
          'INSERT INTO restaurants (id, slug, name, created_at) VALUES ($1, $2, $3, $4) RETURNING id',
          [restaurant.id, restaurant.slug, restaurant.name, restaurant.created_at],
        );
        id = inserted.rows[0].id;
      }
      restaurantIds.set(restaurant.id, id);
    }

    for (const original of dishes) {
      const dish = remoteDish(original);
      dish.restaurant_id = restaurantIds.get(original.restaurant_id);
      if (!dish.restaurant_id) throw new Error(`No se encontró el restaurante del plato ${dish.id}`);
      const existing = await connection.query('SELECT restaurant_id, name FROM dishes WHERE id = $1', [dish.id]);
      if (existing.rowCount
        && (existing.rows[0].restaurant_id !== dish.restaurant_id || existing.rows[0].name !== dish.name)) {
        throw new Error(`El ID ${dish.id} ya pertenece a otro plato en Neon; no se modificó ese registro`);
      }
      const values = dishColumns.map((column) => dish[column] ?? null);
      const placeholders = dishColumns.map((_, index) => `$${index + 1}`).join(', ');
      const updates = dishColumns.filter((column) => column !== 'id')
        .map((column) => `${column} = EXCLUDED.${column}`).join(', ');
      await connection.query(
        `INSERT INTO dishes (${dishColumns.join(', ')}) VALUES (${placeholders}) ON CONFLICT (id) DO UPDATE SET ${updates}`,
        values,
      );
    }

    for (const table of ['restaurants', 'dishes']) {
      await connection.query(`
        SELECT setval(
          pg_get_serial_sequence('${table}', 'id'),
          GREATEST(COALESCE((SELECT MAX(id) FROM ${table}), 1), 1),
          EXISTS (SELECT 1 FROM ${table})
        )
      `);
    }
    await connection.query('COMMIT');
  } catch (error) {
    await connection.query('ROLLBACK');
    throw error;
  } finally {
    connection.release();
  }
}

async function main() {
  const apply = process.argv.includes('--apply');
  const menu = readLocalMenu();
  const files = collectFiles(menu.dishes);
  let totalBytes = 0;
  for (const filePath of files.values()) {
    totalBytes += (await fs.stat(filePath)).size;
  }
  console.log(`Restaurantes: ${menu.restaurants.length}`);
  console.log(`Platos publicados: ${menu.dishes.length}`);
  console.log(`Archivos referenciados: ${files.size} (${totalBytes} bytes)`);
  for (const dish of menu.dishes) console.log(`- ${dish.name}`);
  if (!apply) {
    console.log('Vista previa solamente. Usa --apply cuando DATABASE_URL y Supabase Storage estén configurados.');
    return;
  }

  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL no está configurada');
  const s3Config = readS3Config();
  if (!s3Config) throw new Error('Supabase Storage no está configurado');
  const client = createS3Client(s3Config);
  const pool = await openPostgresPool(process.env.DATABASE_URL);
  try {
    await uploadFiles(client, s3Config.bucket, files);
    await writeRows(pool, menu);
    console.log('Migración completada.');
  } finally {
    await Promise.all([pool.end(), client.destroy()]);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
