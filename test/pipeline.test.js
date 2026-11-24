const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { cropToPlate, OUTPUT_SIZE } = require('../server/services/crop');
const { createMenuImage } = require('../server/services/menu-image');
const { buildDishGlb, fitGlbToDiameter } = require('../server/services/glb');
const { NodeIO } = require('@gltf-transform/core');
const { getBounds } = require('@gltf-transform/functions');
const { realHeightCm, createDraftDish } = require('../server/pipeline');
const { openDatabase } = require('../server/db');

test('pizza se crea con tamaño real de 36 cm', () => {
  const db = openDatabase(':memory:');
  try {
    db.prepare("INSERT INTO restaurants (slug, name) VALUES ('demo', 'Demo')").run();
    const id = createDraftDish(db, { restaurantId: 1, name: 'Muzzarella', pizza: true });
    const dish = db.prepare('SELECT is_pizza, plate_diameter_cm FROM dishes WHERE id = ?').get(id);
    assert.equal(dish.is_pizza, 1);
    assert.equal(dish.plate_diameter_cm, 36);
  } finally {
    db.close();
  }
});

test('realHeightCm calcula el alto de una botella según su contenido', () => {
  assert.ok(Math.abs(realHeightCm(500, 'ml') - 19.85) < 0.1);
  assert.ok(Math.abs(realHeightCm(1.5, 'L') - realHeightCm(1500, 'ml')) < 1e-9);
  assert.ok(realHeightCm(1.5, 'L') > realHeightCm(500, 'ml'));
  assert.equal(realHeightCm('', 'ml'), null);
  assert.ok(Math.abs(realHeightCm(500, 'ml', 'vaso') - 12.7) < 0.1);
  assert.ok(realHeightCm(250, 'ml', 'copa') < realHeightCm(250, 'ml', 'vaso'));
});

test('cropToPlate devuelve un PNG cuadrado con transparencia fuera del círculo', async () => {
  const input = await sharp({
    create: { width: 800, height: 600, channels: 3, background: '#ff0000' },
  }).png().toBuffer();

  const { png, size } = await cropToPlate(input, { cx: 400, cy: 300, r: 200 });
  const meta = await sharp(png).metadata();
  assert.equal(size, OUTPUT_SIZE);
  assert.equal(meta.width, OUTPUT_SIZE);
  assert.equal(meta.height, OUTPUT_SIZE);
  assert.equal(meta.hasAlpha, true);

  const { data } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const alphaAt = (x, y) => data[(y * OUTPUT_SIZE + x) * 4 + 3];
  assert.equal(alphaAt(0, 0), 0, 'esquina debe ser transparente');
  assert.equal(alphaAt(OUTPUT_SIZE / 2, OUTPUT_SIZE / 2), 255, 'centro debe ser opaco');
});

test('createMenuImage reduce el tamaño y limita las dimensiones para la carta', async () => {
  const photo = await sharp({
    create: { width: 1600, height: 1200, channels: 3, background: '#c9a46a' },
  }).jpeg({ quality: 95 }).toBuffer();

  const optimized = await createMenuImage(photo);
  const meta = await sharp(optimized).metadata();
  assert.equal(meta.format, 'webp');
  assert.deepEqual([meta.width, meta.height], [640, 480]);
  assert.ok(optimized.length < photo.length);
});

test('buildDishGlb genera plato sólido con superficie texturizada y diámetro en metros', async () => {
  const texturePng = await sharp({
    create: { width: 16, height: 16, channels: 3, background: '#c9a46a' },
  }).png().toBuffer();

  const glb = await buildDishGlb({ texturePng, diameterCm: 26 });
  const doc = await new NodeIO().readBinary(new Uint8Array(glb));
  const root = doc.getRoot();
  assert.equal(root.listTextures().length, 1);

  const primitives = root.listMeshes()[0].listPrimitives();
  assert.equal(primitives.length, 2, 'superficie superior y volumen lateral/base');
  const top = primitives[0].getAttribute('POSITION');
  const [min, max] = [top.getMin([]), top.getMax([])];
  const widthMeters = max[0] - min[0];
  assert.ok(Math.abs(widthMeters - 0.26) < 0.01, `diámetro ${widthMeters} m, esperado 0.26 m`);
  assert.ok(primitives.every((p) => p.getAttribute('NORMAL')), 'todas las primitivas tienen normales');
});

test('fitGlbToDiameter escala el modelo al diámetro en metros y apoya la base en y=0', async () => {
  const texturePng = await sharp({
    create: { width: 16, height: 16, channels: 3, background: '#c9a46a' },
  }).png().toBuffer();
  const glb = await buildDishGlb({ texturePng, diameterCm: 40 });

  const fitted = await fitGlbToDiameter(glb, 26);
  const doc = await new NodeIO().readBinary(new Uint8Array(fitted));
  const fit = doc.getRoot().listNodes().find((n) => n.getName() === 'fit');
  const [s] = fit.getScale();
  const [, ty] = fit.getTranslation();
  const minY = Math.min(...doc.getRoot().listMeshes()[0].listPrimitives().map((p) => p.getAttribute('POSITION').getMin([])[1]));
  const pos = doc.getRoot().listMeshes()[0].listPrimitives()[0].getAttribute('POSITION');
  const [min, max] = [pos.getMin([]), pos.getMax([])];

  assert.ok(Math.abs((max[0] - min[0]) * s - 0.26) < 1e-6, 'diámetro final 0.26 m');
  assert.ok(Math.abs(ty + s * minY) < 1e-6, 'base apoyada en y=0');
});

test('fitGlbToDiameter considera transformaciones de nodos y limita diámetro y altura', async () => {
  const texturePng = await sharp({
    create: { width: 16, height: 16, channels: 3, background: '#c9a46a' },
  }).png().toBuffer();
  const original = await buildDishGlb({ texturePng, diameterCm: 40 });
  const sourceDoc = await new NodeIO().readBinary(new Uint8Array(original));
  sourceDoc.getRoot().listNodes().find((node) => node.getName() === 'dish')
    .setScale([1, 8, 1])
    .setTranslation([0.2, 1, -0.3]);
  const transformed = Buffer.from(await new NodeIO().writeBinary(sourceDoc));

  const fitted = await fitGlbToDiameter(transformed, 26, 2);
  const doc = await new NodeIO().readBinary(new Uint8Array(fitted));
  const bounds = getBounds(doc.getRoot().listScenes()[0]);
  const diameter = Math.max(bounds.max[0] - bounds.min[0], bounds.max[2] - bounds.min[2]);
  const height = bounds.max[1] - bounds.min[1];

  assert.ok(diameter <= 0.26 + 1e-6, `diámetro ${diameter} m no excede 0.26 m`);
  assert.ok(Math.abs(height - 0.02) < 1e-6, `altura ${height} m debe ajustarse a 0.02 m`);
  assert.ok(Math.abs(bounds.min[1]) < 1e-6, 'base apoyada en y=0');
});

test('optimizeGlb reduce las caras por debajo del límite y conserva la textura', async () => {
  const { optimizeGlb } = require('../server/services/optimize');
  const pixels = Buffer.alloc(16 * 16 * 3);
  pixels.forEach((_, index) => { pixels[index] = (index * 7) % 256; });
  const texturePng = await sharp(pixels, { raw: { width: 16, height: 16, channels: 3 } }).png().toBuffer();

  const glb = await buildDishGlb({ texturePng, diameterCm: 26 });
  const faceCount = async (buffer) => {
    const doc = await new NodeIO().readBinary(new Uint8Array(buffer));
    let faces = 0;
    for (const mesh of doc.getRoot().listMeshes()) {
      for (const prim of mesh.listPrimitives()) faces += prim.getIndices().getCount() / 3;
    }
    return { faces, textures: doc.getRoot().listTextures().length };
  };

  const before = await faceCount(glb);
  const limit = Math.floor(before.faces / 4);
  const after = await faceCount(await optimizeGlb(glb, { maxFaces: limit }));
  assert.ok(after.faces <= limit * 1.1, `caras ${after.faces} deben acercarse al límite ${limit}`);
  assert.equal(after.textures, 1);
});
