const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'carta-test-'));
process.env.RESTAURANT_PASSWORD = 'secreto-restaurante';
process.env.ADMIN_PASSWORD = 'secreto-admin';
process.env.TRIPO_API_KEY = '';
process.env.WORKER_URL = '';
process.env.MESHY_API_KEY = '';

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/index');
const {
  createDraftDish, savePendingPhoto, generatePendingDish, publishPendingDish, DATA_DIR,
} = require('../server/pipeline');
const { buildDishGlb } = require('../server/services/glb');
const { optimizePublishedPhotos } = require('../scripts/optimize-menu-images');

const RESTAURANT_AUTH = { 'x-restaurant-password': 'secreto-restaurante' };
const ADMIN_AUTH = { 'x-admin-password': 'secreto-admin' };
const CIRCLE = { cx: 150, cy: 150, r: 140 };

async function samplePhoto() {
  return sharp({ create: { width: 300, height: 300, channels: 3, background: { r: 200, g: 180, b: 150 } } })
    .jpeg().toBuffer();
}

function photoForm(fields) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}

async function withServer(fn) {
  const db = openDatabase(':memory:');
  db.prepare("INSERT INTO restaurants (slug, name) VALUES ('demo', 'Demo'), ('otro', 'Otro')").run();
  const server = createApp(db).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ base, db });
  } finally {
    server.close();
    db.close();
  }
}

function restaurantId(db, slug) {
  return db.prepare('SELECT id FROM restaurants WHERE slug = ?').get(slug).id;
}

test('restaurante: exige la contraseña del restaurante', async () => {
  await withServer(async ({ base }) => {
    assert.equal((await fetch(`${base}/api/restaurant/demo/dishes`)).status, 401);
    const wrong = await fetch(`${base}/api/restaurant/demo/dishes`, { headers: { 'x-restaurant-password': 'mal' } });
    assert.equal(wrong.status, 401);
    const ok = await fetch(`${base}/api/restaurant/demo/dishes`, { headers: RESTAURANT_AUTH });
    assert.equal(ok.status, 200);
    const missing = await fetch(`${base}/api/restaurant/nope/dishes`, { headers: RESTAURANT_AUTH });
    assert.equal(missing.status, 404);
  });
});

test('restaurante: agrupa platos en publicados, pendientes y reemplazos', async () => {
  await withServer(async ({ base, db }) => {
    const id = restaurantId(db, 'demo');
    db.prepare(`INSERT INTO dishes (restaurant_id, name, plate_diameter_cm, status, photo_path)
                VALUES (?, 'Publicado', 20, 'published', 'x.jpg')`).run(id);
    db.prepare(`INSERT INTO dishes (restaurant_id, name, plate_diameter_cm, status, pending_photo_path)
                VALUES (?, 'Pendiente', 20, 'draft', 'p.jpg')`).run(id);
    db.prepare(`INSERT INTO dishes (restaurant_id, name, plate_diameter_cm, status, photo_path, pending_photo_path, pending_status)
                VALUES (?, 'Reemplazo', 20, 'published', 'x.jpg', 'p.jpg', 'ready')`).run(id);

    const res = await fetch(`${base}/api/restaurant/demo/dishes`, { headers: RESTAURANT_AUTH });
    const groups = await res.json();
    assert.deepEqual(groups.published.map((d) => d.name), ['Publicado']);
    assert.deepEqual(groups.draft.map((d) => d.name), ['Pendiente']);
    assert.deepEqual(groups.replacements.map((d) => [d.name, d.pending_status]), [['Reemplazo', 'ready']]);
  });
});

test('restaurante: un reemplazo no saca el plato de la carta y no se puede enviar sobre un borrador', async () => {
  await withServer(async ({ base, db }) => {
    const id = restaurantId(db, 'demo');
    const published = db.prepare(`INSERT INTO dishes (restaurant_id, name, plate_diameter_cm, status, photo_path)
                VALUES (?, 'Milanesa', 26, 'published', 'x.jpg')`).run(id).lastInsertRowid;
    const draft = db.prepare(`INSERT INTO dishes (restaurant_id, name, plate_diameter_cm, status)
                VALUES (?, 'Nuevo', 20, 'draft')`).run(id).lastInsertRowid;
    const photo = await samplePhoto();

    const replaced = await fetch(`${base}/api/restaurant/demo/dishes/${published}/replacement`, {
      method: 'POST',
      headers: RESTAURANT_AUTH,
      body: photoForm({ photo: new Blob([photo], { type: 'image/jpeg' }), circle: JSON.stringify(CIRCLE) }),
    });
    assert.equal(replaced.status, 201);
    assert.equal((await replaced.json()).pending_status, null);

    const menu = await (await fetch(`${base}/api/restaurants/demo/dishes`)).json();
    assert.deepEqual(menu.map((d) => d.name), ['Milanesa']);
    assert.equal(db.prepare('SELECT status FROM dishes WHERE id = ?').get(published).status, 'published');

    const onDraft = await fetch(`${base}/api/restaurant/demo/dishes/${draft}/replacement`, {
      method: 'POST',
      headers: RESTAURANT_AUTH,
      body: photoForm({ photo: new Blob([photo], { type: 'image/jpeg' }), circle: JSON.stringify(CIRCLE) }),
    });
    assert.equal(onDraft.status, 409);

    const otherRestaurant = await fetch(`${base}/api/restaurant/otro/dishes/${published}/replacement`, {
      method: 'POST',
      headers: RESTAURANT_AUTH,
      body: photoForm({ photo: new Blob([photo], { type: 'image/jpeg' }), circle: JSON.stringify(CIRCLE) }),
    });
    assert.equal(otherRestaurant.status, 404);
  });
});

test('restaurante: el alta queda como borrador pendiente de conversión', async () => {
  await withServer(async ({ base, db }) => {
    const photo = await samplePhoto();
    const res = await fetch(`${base}/api/restaurant/demo/dishes`, {
      method: 'POST',
      headers: RESTAURANT_AUTH,
      body: photoForm({
        name: 'Flan',
        photo: new Blob([photo], { type: 'image/jpeg' }),
        circle: JSON.stringify(CIRCLE),
      }),
    });
    assert.equal(res.status, 201);
    const dish = await res.json();
    assert.equal(dish.status, 'draft');
    const groups = await (await fetch(`${base}/api/restaurant/demo/dishes`, { headers: RESTAURANT_AUTH })).json();
    assert.deepEqual(groups.draft.map((d) => d.name), ['Flan']);
    assert.equal(db.prepare('SELECT glb_path FROM dishes WHERE id = ?').get(dish.id).glb_path, null);
  });
});

test('admin: el alta crea un borrador y no se publica sin generar el 3D', async () => {
  await withServer(async ({ base, db }) => {
    restaurantId(db, 'demo');
    const photo = await samplePhoto();
    const res = await fetch(`${base}/api/admin/dishes`, {
      method: 'POST',
      headers: ADMIN_AUTH,
      body: photoForm({
        name: 'Flan',
        photo: new Blob([photo], { type: 'image/jpeg' }),
        circle: JSON.stringify(CIRCLE),
      }),
    });
    assert.equal(res.status, 201);
    const dish = await res.json();
    assert.equal(dish.status, 'draft');

    const pending = await (await fetch(`${base}/api/admin/dishes/pending`, { headers: ADMIN_AUTH })).json();
    assert.deepEqual(pending.map((d) => d.id), [dish.id]);

    const early = await fetch(`${base}/api/admin/dishes/${dish.id}/publish`, { method: 'POST', headers: ADMIN_AUTH });
    assert.equal(early.status, 409);
  });
});

test('publishPendingDish mueve los archivos, guarda el anterior en old/ y limpia las columnas pending', async () => {
  const db = openDatabase(':memory:');
  try {
    db.prepare("INSERT INTO restaurants (slug, name) VALUES ('demo', 'Demo')").run();
    const id = createDraftDish(db, { restaurantId: restaurantId(db, 'demo'), name: 'Milanesa' });
    const dir = path.join(DATA_DIR, 'dishes', String(id));

    await savePendingPhoto(db, id, await samplePhoto(), CIRCLE);
    await generatePendingDish(db, id);
    assert.equal(db.prepare('SELECT pending_status FROM dishes WHERE id = ?').get(id).pending_status, 'ready');

    await publishPendingDish(db, id);
    const first = db.prepare('SELECT * FROM dishes WHERE id = ?').get(id);
    assert.equal(first.status, 'published');
    assert.equal(first.glb_path, path.join(dir, 'model.glb'));
    assert.ok(fs.existsSync(path.join(dir, 'model.glb')));
    assert.ok(fs.existsSync(path.join(dir, 'model.usdz')));
    assert.ok(fs.existsSync(path.join(dir, 'card.webp')));
    assert.equal(first.pending_photo_path, null);
    assert.equal(first.pending_glb_path, null);
    assert.equal(first.pending_status, null);
    assert.equal(fs.existsSync(path.join(dir, 'old')), true);
    assert.equal(fs.existsSync(path.join(dir, 'old', 'model.glb')), false);

    await savePendingPhoto(db, id, await samplePhoto(), CIRCLE);
    await generatePendingDish(db, id);
    await publishPendingDish(db, id);
    assert.equal(db.prepare('SELECT status FROM dishes WHERE id = ?').get(id).status, 'published');
    assert.ok(fs.existsSync(path.join(dir, 'old', 'model.glb')));
    assert.ok(fs.existsSync(path.join(dir, 'old', 'card.webp')));
  } finally {
    db.close();
  }
});

async function publishedDish(db, slug, name) {
  const id = createDraftDish(db, { restaurantId: restaurantId(db, slug), name });
  await savePendingPhoto(db, id, await samplePhoto(), CIRCLE);
  await generatePendingDish(db, id);
  await publishPendingDish(db, id);
  return id;
}

test('menú: sirve la imagen WebP versionada y el backfill genera las faltantes', async () => {
  await withServer(async ({ base, db }) => {
    const id = await publishedDish(db, 'demo', 'Milanesa');
    const dir = path.join(DATA_DIR, 'dishes', String(id));
    const menu = await (await fetch(`${base}/api/restaurants/demo/dishes`)).json();
    assert.match(menu[0].photo_url, /^\/media\/dishes\/\d+\/card\.webp\?v=/);

    const response = await fetch(new URL(menu[0].photo_url, base));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /image\/webp/);
    assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.ok(fs.existsSync(path.join(dir, 'photo.jpg')), 'el original permanece disponible');

    fs.unlinkSync(path.join(dir, 'card.webp'));
    db.prepare('UPDATE dishes SET updated_at = NULL WHERE id = ?').run(id);
    const result = await optimizePublishedPhotos(db);
    assert.deepEqual(result, { generated: 1, skipped: 0 });
    assert.ok(fs.existsSync(path.join(dir, 'card.webp')));

    const skipped = await optimizePublishedPhotos(db);
    assert.deepEqual(skipped, { generated: 0, skipped: 1 });
  });
});

test('restaurante: quita platos publicados y borra pendientes, sin tocar los de otro local', async () => {
  await withServer(async ({ base, db }) => {
    const published = await publishedDish(db, 'demo', 'Milanesa');
    const draft = createDraftDish(db, { restaurantId: restaurantId(db, 'demo'), name: 'Nuevo' });
    const ajeno = await publishedDish(db, 'otro', 'Ajeno');
    const dir = path.join(DATA_DIR, 'dishes', String(published));
    assert.equal(fs.existsSync(dir), true);

    const removed = await fetch(`${base}/api/restaurant/demo/dishes/${published}`, { method: 'DELETE', headers: RESTAURANT_AUTH });
    assert.equal(removed.status, 204);
    assert.equal(fs.existsSync(dir), false);
    assert.equal(db.prepare('SELECT id FROM dishes WHERE id = ?').get(published), undefined);
    assert.deepEqual(await (await fetch(`${base}/api/restaurants/demo/dishes`)).json(), []);

    const onDraft = await fetch(`${base}/api/restaurant/demo/dishes/${draft}`, { method: 'DELETE', headers: RESTAURANT_AUTH });
    assert.equal(onDraft.status, 204);
    assert.equal(db.prepare('SELECT id FROM dishes WHERE id = ?').get(draft), undefined);

    const otherDish = await fetch(`${base}/api/restaurant/demo/dishes/${ajeno}`, { method: 'DELETE', headers: RESTAURANT_AUTH });
    assert.equal(otherDish.status, 404);
    assert.ok(db.prepare('SELECT id FROM dishes WHERE id = ?').get(ajeno));
  });
});

test('admin: lista los publicados y quita uno de la carta', async () => {
  await withServer(async ({ base, db }) => {
    const id = await publishedDish(db, 'demo', 'Milanesa');
    const listed = await (await fetch(`${base}/api/admin/dishes/published`, { headers: ADMIN_AUTH })).json();
    assert.deepEqual(listed.map((d) => [d.name, d.restaurant_slug]), [['Milanesa', 'demo']]);

    const removed = await fetch(`${base}/api/admin/dishes/${id}`, { method: 'DELETE', headers: ADMIN_AUTH });
    assert.equal(removed.status, 204);
    assert.equal(db.prepare('SELECT id FROM dishes WHERE id = ?').get(id), undefined);
    assert.equal(fs.existsSync(path.join(DATA_DIR, 'dishes', String(id))), false);
  });
});

test('admin: sube un .glb para un plato pendiente y queda listo para publicar', async () => {
  await withServer(async ({ base, db }) => {
    const id = createDraftDish(db, { restaurantId: restaurantId(db, 'demo'), name: 'Flan' });
    await savePendingPhoto(db, id, await samplePhoto(), CIRCLE);
    const texturePng = await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 200, g: 180, b: 150 } } })
      .png().toBuffer();
    const glb = await buildDishGlb({ texturePng, diameterCm: 12 });

    const uploaded = await fetch(`${base}/api/admin/dishes/${id}/glb`, {
      method: 'POST',
      headers: ADMIN_AUTH,
      body: photoForm({ glb: new Blob([glb], { type: 'model/gltf-binary' }) }),
    });
    assert.equal(uploaded.status, 200);
    assert.equal(db.prepare('SELECT pending_status FROM dishes WHERE id = ?').get(id).pending_status, 'ready');
    assert.equal(fs.existsSync(path.join(DATA_DIR, 'dishes', String(id), 'pending', 'model.usdz')), true);

    const published = await fetch(`${base}/api/admin/dishes/${id}/publish`, { method: 'POST', headers: ADMIN_AUTH });
    assert.equal(published.status, 200);
    assert.equal(db.prepare('SELECT status FROM dishes WHERE id = ?').get(id).status, 'published');
  });
});

test('admin: sube un .glb sin foto pendiente o sin archivo se rechaza', async () => {
  await withServer(async ({ base, db }) => {
    const id = createDraftDish(db, { restaurantId: restaurantId(db, 'demo'), name: 'Flan' });
    const sinArchivo = await fetch(`${base}/api/admin/dishes/${id}/glb`, {
      method: 'POST',
      headers: ADMIN_AUTH,
      body: photoForm({}),
    });
    assert.equal(sinArchivo.status, 409);

    await savePendingPhoto(db, id, await samplePhoto(), CIRCLE);
    const vacio = await fetch(`${base}/api/admin/dishes/${id}/glb`, {
      method: 'POST',
      headers: ADMIN_AUTH,
      body: photoForm({}),
    });
    assert.equal(vacio.status, 400);
  });
});

test('admin: las categorías salen de los platos publicados', async () => {
  await withServer(async ({ base, db }) => {
    const id = restaurantId(db, 'demo');
    db.prepare(`INSERT INTO dishes (restaurant_id, name, category, plate_diameter_cm, status)
                VALUES (?, 'Flan', 'Postres', 12, 'published')`).run(id);
    db.prepare(`INSERT INTO dishes (restaurant_id, name, category, plate_diameter_cm, status)
                VALUES (?, 'Agua', 'Bebidas', 12, 'draft')`).run(id);
    const categories = await (await fetch(`${base}/api/admin/categories`, { headers: ADMIN_AUTH })).json();
    assert.deepEqual(categories, ['Postres']);
  });
});

test('admin: generar y publicar publica el plato al terminar', async () => {
  await withServer(async ({ base, db }) => {
    const id = createDraftDish(db, { restaurantId: restaurantId(db, 'demo'), name: 'Flan' });
    await savePendingPhoto(db, id, await samplePhoto(), CIRCLE);
    const res = await fetch(`${base}/api/admin/dishes/${id}/generate`, {
      method: 'POST',
      headers: { ...ADMIN_AUTH, 'Content-Type': 'application/json' },
      body: JSON.stringify({ publish: true }),
    });
    assert.equal(res.status, 202);
    const status = () => db.prepare('SELECT status FROM dishes WHERE id = ?').get(id).status;
    for (let i = 0; i < 200 && status() !== 'published'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(status(), 'published');
  });
});
