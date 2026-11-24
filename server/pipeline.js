const path = require('node:path');
const { cropToPlate } = require('./services/crop');
const { getOutpaintProvider } = require('./services/outpaint');
const { buildDishGlb, fitGlbToDiameter } = require('./services/glb');
const { glbToUsdz } = require('./services/usdz');
const storage = require('./services/storage');
const { generateModel } = require('./services/meshy');
const sharp = require('sharp');
const { generateTripoGlb } = require('./services/tripo');
const { optimizeGlb } = require('./services/optimize');
const { generateGlb, generateReliefGlb, generatePlateGlb } = require('./services/triposr');
const { createMenuImage } = require('./services/menu-image');

const DATA_DIR = storage.DATA_DIR;
const PUBLISHED_FILES = ['photo.jpg', 'card.webp', 'texture.png', 'model.glb', 'model.usdz'];

function dishDir(dishId) {
  return path.join(DATA_DIR, 'dishes', String(dishId));
}

function pendingDir(dishId) {
  return path.join(dishDir(dishId), 'pending');
}

async function generateWorkerGlb(texturePng, { photoBuffer, circle }) {
  const mode = process.env.WORKER_MODE || 'plate';
  if (mode === 'triposr') return generateGlb(texturePng);
  if (mode === 'relief') return generateReliefGlb(texturePng);
  const photo = await sharp(photoBuffer).rotate().jpeg({ quality: 95 }).toBuffer();
  return generatePlateGlb(photo, circle);
}

async function saveModels(glb, dir) {
  const glbPath = path.join(dir, 'model.glb');
  await storage.writeFile(glbPath, glb);
  const usdzPath = path.join(dir, 'model.usdz');
  await storage.writeFile(usdzPath, await glbToUsdz(glb));
  return { glbPath, usdzPath };
}

async function buildModels(texturePng, diameterCm, heightCm, dir, source) {
  if (process.env.TRIPO_API_KEY) {
    const glb = await generateTripoGlb(source.photoBuffer, source.circle);
    return saveModels(await fitGlbToDiameter(await optimizeGlb(glb), diameterCm, heightCm), dir);
  }

  if (process.env.WORKER_URL) {
    const glb = await generateWorkerGlb(texturePng, source);
    return saveModels(await fitGlbToDiameter(await optimizeGlb(glb), diameterCm, heightCm), dir);
  }

  if (process.env.MESHY_API_KEY) {
    const { glb } = await generateModel(texturePng);
    return saveModels(await fitGlbToDiameter(await optimizeGlb(glb), diameterCm, heightCm), dir);
  }

  return saveModels(await buildDishGlb({ texturePng, diameterCm }), dir);
}

async function savePendingPhoto(db, dishId, photoBuffer, circle) {
  const dir = pendingDir(dishId);
  await storage.mkdir(dir, { recursive: true });
  const photoPath = path.join(dir, 'photo.jpg');
  await storage.writeFile(photoPath, photoBuffer);
  await db.prepare(`
    UPDATE dishes
    SET pending_photo_path = ?, pending_circle = ?, pending_texture_path = NULL,
        pending_glb_path = NULL, pending_usdz_path = NULL, pending_status = NULL,
        updated_at = datetime('now')
    WHERE id = ?
  `).run(photoPath, JSON.stringify(circle), dishId);
}

async function generatePendingDish(db, dishId) {
  const dish = await db.prepare('SELECT * FROM dishes WHERE id = ?').get(dishId);
  if (!dish) throw new Error(`Plato ${dishId} no existe`);
  if (!dish.pending_photo_path) throw new Error('El plato no tiene una foto pendiente de convertir');

  await db.prepare("UPDATE dishes SET pending_status = 'processing' WHERE id = ?").run(dishId);
  try {
    const dir = pendingDir(dishId);
    const photoBuffer = await storage.readFile(dish.pending_photo_path);
    const circle = JSON.parse(dish.pending_circle);

    const plate = await cropToPlate(photoBuffer, circle);
    const outpaint = await getOutpaintProvider()(plate.png);

    const texturePath = path.join(dir, 'texture.png');
    await storage.writeFile(texturePath, outpaint.png);

    const { glbPath, usdzPath } = await buildModels(outpaint.png, dish.plate_diameter_cm, dish.real_height_cm, dir, { photoBuffer, circle });

    await db.prepare(`
      UPDATE dishes
      SET pending_texture_path = ?, pending_glb_path = ?, pending_usdz_path = ?, pending_status = 'ready'
      WHERE id = ?
    `).run(texturePath, glbPath, usdzPath, dishId);
  } catch (err) {
    await db.prepare("UPDATE dishes SET pending_status = 'failed' WHERE id = ?").run(dishId);
    throw err;
  }
}

async function attachPendingGlb(db, dishId, glb) {
  const dish = await db.prepare('SELECT * FROM dishes WHERE id = ?').get(dishId);
  if (!dish) throw new Error(`Plato ${dishId} no existe`);
  const dir = pendingDir(dishId);
  await storage.mkdir(dir, { recursive: true });

  const photoBuffer = await storage.readFile(dish.pending_photo_path);
  const plate = await cropToPlate(photoBuffer, JSON.parse(dish.pending_circle));
  const texturePath = path.join(dir, 'texture.png');
  await storage.writeFile(texturePath, plate.png);

  const optimized = await optimizeGlb(glb);
  const model = await fitGlbToDiameter(optimized, dish.plate_diameter_cm, dish.real_height_cm);
  const { glbPath, usdzPath } = await saveModels(model, dir);
  await db.prepare(`
    UPDATE dishes
    SET pending_texture_path = ?, pending_glb_path = ?, pending_usdz_path = ?, pending_status = 'ready',
        updated_at = datetime('now')
    WHERE id = ?
  `).run(texturePath, glbPath, usdzPath, dishId);
}

async function moveIfExists(from, to) {
  try {
    await storage.rename(from, to);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

async function publishPendingDish(db, dishId) {
  const dish = await db.prepare('SELECT * FROM dishes WHERE id = ?').get(dishId);
  if (!dish) throw new Error(`Plato ${dishId} no existe`);
  if (dish.pending_status !== 'ready') throw new Error('El modelo nuevo todavía no está listo para publicar');

  const dir = dishDir(dishId);
  const pending = pendingDir(dishId);
  const pendingPhotoPath = path.join(pending, 'photo.jpg');
  const cardImage = await createMenuImage(await storage.readFile(pendingPhotoPath));
  await storage.writeFile(path.join(pending, 'card.webp'), cardImage);

  const backup = path.join(dir, 'old');
  await storage.rm(backup, { recursive: true, force: true });
  await storage.mkdir(backup, { recursive: true });
  for (const name of PUBLISHED_FILES) {
    await moveIfExists(path.join(dir, name), path.join(backup, name));
  }
  for (const name of PUBLISHED_FILES) {
    await storage.rename(path.join(pending, name), path.join(dir, name));
  }

  await db.prepare(`
    UPDATE dishes
    SET photo_path = ?, texture_path = ?, glb_path = ?, usdz_path = ?, status = 'published',
        updated_at = ?,
        pending_photo_path = NULL, pending_texture_path = NULL, pending_glb_path = NULL,
        pending_usdz_path = NULL, pending_circle = NULL, pending_status = NULL
    WHERE id = ?
  `).run(
    path.join(dir, 'photo.jpg'),
    path.join(dir, 'texture.png'),
    path.join(dir, 'model.glb'),
    path.join(dir, 'model.usdz'),
    new Date().toISOString(),
    dishId,
  );
}

const DEFAULT_PLATE_DIAMETER_CM = 26;
const PIZZA_DIAMETER_CM = 36;
const CONTAINER_HEIGHT_RATIO = { botella: 3.5, vaso: 1.8, copa: 1.0 };

function realHeightCm(volume, unit, container = 'botella') {
  const value = Number(volume);
  if (!value) return null;
  const cm3 = unit === 'L' ? value * 1000 : value;
  const ratio = CONTAINER_HEIGHT_RATIO[container] || CONTAINER_HEIGHT_RATIO.botella;
  const diameter = Math.cbrt((4 * cm3) / (Math.PI * ratio));
  return ratio * diameter;
}

function createDraftDish(db, { restaurantId, name, description, price, category, volume, unit, container, pizza }) {
  const info = db.prepare(`
    INSERT INTO dishes (restaurant_id, name, description, price, category, plate_diameter_cm, real_height_cm, is_pizza, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `).run(
    restaurantId, name, description || null, price ? Number(price) : null, category || null,
    pizza ? PIZZA_DIAMETER_CM : DEFAULT_PLATE_DIAMETER_CM, realHeightCm(volume, unit, container), pizza ? 1 : 0,
  );
  return info && typeof info.then === 'function'
    ? info.then((result) => result.lastInsertRowid)
    : info.lastInsertRowid;
}

async function deleteDish(db, dishId) {
  await db.prepare('DELETE FROM dishes WHERE id = ?').run(dishId);
  await storage.rm(dishDir(dishId), { recursive: true, force: true });
}

module.exports = {
  createDraftDish,
  realHeightCm,
  savePendingPhoto,
  generatePendingDish,
  attachPendingGlb,
  publishPendingDish,
  deleteDish,
  DATA_DIR,
};
