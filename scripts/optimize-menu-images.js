const fs = require('node:fs');
const path = require('node:path');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const { openDatabase } = require('../server/db');
const storage = require('../server/services/storage');
const { createMenuImage } = require('../server/services/menu-image');

async function exists(filePath) {
  try {
    await storage.readFile(filePath);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

async function optimizePublishedPhotos(db, { force = false } = {}) {
  const dishes = await db.prepare(`
    SELECT id, photo_path FROM dishes
    WHERE status = 'published' AND photo_path IS NOT NULL
    ORDER BY id
  `).all();
  let generated = 0;
  let skipped = 0;

  for (const dish of dishes) {
    const outputPath = path.join(path.dirname(dish.photo_path), 'card.webp');
    if (!force && await exists(outputPath)) {
      skipped++;
      continue;
    }

    const original = await storage.readFile(dish.photo_path);
    const optimized = await createMenuImage(original);
    await storage.writeFile(outputPath, optimized);
    const updateVersion = force
      ? 'UPDATE dishes SET updated_at = ? WHERE id = ?'
      : 'UPDATE dishes SET updated_at = COALESCE(updated_at, ?) WHERE id = ?';
    await db.prepare(updateVersion)
      .run(new Date().toISOString(), dish.id);
    generated++;
    console.log(`Plato ${dish.id}: ${original.length} -> ${optimized.length} bytes`);
  }

  return { generated, skipped };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--force') || args.filter((arg) => arg === '--force').length > 1) {
    throw new Error('Uso: npm run optimize:menu-images [-- --force]');
  }
  const db = await openDatabase();
  try {
    const { generated, skipped } = await optimizePublishedPhotos(db, { force: args.includes('--force') });
    console.log(`Imágenes WebP generadas: ${generated}; ya existentes: ${skipped}.`);
  } finally {
    if (typeof db.close === 'function') await db.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}

module.exports = { optimizePublishedPhotos };
