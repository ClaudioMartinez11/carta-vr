const fs = require('node:fs/promises');
const path = require('node:path');
const { buildUsdz } = require('../server/services/usdz');

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

async function backupPath(oldDir) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  let suffix = 0;
  while (true) {
    const tail = suffix ? `-${suffix}` : '';
    const candidate = path.join(oldDir, `model-${timestamp}${tail}.usdz`);
    if (!(await exists(candidate))) return candidate;
    suffix++;
  }
}

async function regenerateUsdz({ dataDir, dryRun = false } = {}) {
  const root = path.resolve(dataDir || process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
  const dishesDir = path.join(root, 'dishes');
  const entries = await fs.readdir(dishesDir, { withFileTypes: true });
  const dishes = entries.filter((entry) => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
  let found = 0;

  for (const dish of dishes) {
    const dishDir = path.join(dishesDir, dish.name);
    const glbPath = path.join(dishDir, 'model.glb');
    if (!(await exists(glbPath))) continue;
    found++;

    const usdzPath = path.join(dishDir, 'model.usdz');
    const hadUsdz = await exists(usdzPath);
    const oldDir = path.join(dishDir, 'old');
    const savedUsdzPath = hadUsdz ? await backupPath(oldDir) : null;
    if (dryRun) {
      const backupMessage = savedUsdzPath
        ? `; respaldo ${path.relative(root, savedUsdzPath)}`
        : '; sin USDZ anterior para respaldar';
      console.log(`${dish.name}: regenerar ${path.relative(root, glbPath)} -> ${path.relative(root, usdzPath)}${backupMessage}`);
      continue;
    }

    if (savedUsdzPath) {
      await fs.mkdir(oldDir, { recursive: true });
      await fs.copyFile(usdzPath, savedUsdzPath, fs.constants.COPYFILE_EXCL);
    }

    const temporaryPath = path.join(dishDir, `.model.${process.pid}.${Date.now()}.tmp.usdz`);
    try {
      await buildUsdz(glbPath, temporaryPath);
      if (hadUsdz) await fs.rm(usdzPath);
      await fs.rename(temporaryPath, usdzPath);
      console.log(`${dish.name}: USDZ regenerado${savedUsdzPath ? `; respaldo ${path.relative(root, savedUsdzPath)}` : ''}`);
    } finally {
      await fs.rm(temporaryPath, { force: true });
    }
  }

  if (!found) console.log(`No se encontraron archivos model.glb en ${dishesDir}`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--dry-run') || args.filter((arg) => arg === '--dry-run').length > 1) {
    throw new Error('Uso: node scripts/regenerar-usdz.js [--dry-run]');
  }
  await regenerateUsdz({ dryRun: args.includes('--dry-run') });
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}

module.exports = { regenerateUsdz };
