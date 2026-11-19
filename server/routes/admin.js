const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');
const { createDraftDish, savePendingPhoto, generatePendingDish, attachPendingGlb, publishPendingDish, deleteDish } = require('../pipeline');
const { parseCircle } = require('./circle');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
const glbUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });

function requireAdmin(req, res, next) {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) return res.status(500).json({ error: 'ADMIN_PASSWORD no está configurada' });
  if (req.get('x-admin-password') !== expected) return res.status(401).json({ error: 'No autorizado' });
  next();
}

function adminRouter(db, { publicBaseUrl }) {
  const router = express.Router();
  router.use(requireAdmin);

  router.get('/check', (req, res) => res.json({ ok: true }));

  router.get('/restaurants/:slug/qr', async (req, res, next) => {
    try {
      const restaurant = await db.prepare('SELECT slug FROM restaurants WHERE slug = ?').get(req.params.slug);
      if (!restaurant) return res.status(404).json({ error: 'Restaurante no encontrado' });
      const png = await QRCode.toBuffer(`${publicBaseUrl}/menu/${restaurant.slug}`, { width: 512 });
      res.type('png').send(png);
    } catch (err) {
      next(err);
    }
  });

  router.post('/dishes', upload.single('photo'), async (req, res, next) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'Falta la foto del plato' });
      const { name, description, price, category, volume, unit, container, pizza } = req.body;
      if (!name) return res.status(400).json({ error: 'name es obligatorio' });
      const restaurant = await db.prepare('SELECT id FROM restaurants ORDER BY id LIMIT 1').get();
      if (!restaurant) return res.status(404).json({ error: 'No hay restaurante cargado' });
      const circle = parseCircle(req.body.circle);

      const id = await createDraftDish(db, {
        restaurantId: restaurant.id, name, description, price, category, volume, unit, container, pizza: pizza === '1',
      });
      await savePendingPhoto(db, id, req.file.buffer, circle);
      const dish = await db.prepare('SELECT id, name, status, pending_status FROM dishes WHERE id = ?').get(id);
      res.status(201).json(dish);
    } catch (err) {
      next(err);
    }
  });

  router.get('/categories', async (req, res) => {
    const rows = await db.prepare(`
      SELECT DISTINCT category FROM dishes
      WHERE status = 'published' AND category IS NOT NULL AND category <> ''
      ORDER BY category
    `).all();
    res.json(rows.map((row) => row.category));
  });

  router.get('/dishes/pending', async (req, res) => {
    const dishes = await db.prepare(`
      SELECT d.id, d.name, d.status, d.pending_status, d.plate_diameter_cm, r.slug AS restaurant_slug
      FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
      WHERE d.pending_photo_path IS NOT NULL
      ORDER BY d.id DESC
    `).all();
    res.json(dishes);
  });

  router.get('/dishes/published', async (req, res) => {
    const dishes = await db.prepare(`
      SELECT d.id, d.name, r.slug AS restaurant_slug
      FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
      WHERE d.status = 'published' AND d.pending_photo_path IS NULL
      ORDER BY r.slug, d.name
    `).all();
    res.json(dishes);
  });

  router.post('/dishes/:id/generate', express.json(), async (req, res) => {
    const dish = await db.prepare('SELECT id, pending_photo_path, pending_status FROM dishes WHERE id = ?').get(req.params.id);
    if (!dish) return res.status(404).json({ error: 'Plato no encontrado' });
    if (!dish.pending_photo_path) return res.status(409).json({ error: 'El plato no tiene una foto pendiente' });
    if (dish.pending_status === 'processing') return res.status(409).json({ error: 'Ya se está generando' });
    const publish = req.body?.publish === true;
    generatePendingDish(db, dish.id)
      .then(() => (publish ? publishPendingDish(db, dish.id) : null))
      .catch((err) => console.error(`Plato ${dish.id}:`, err));
    res.status(202).json({ id: dish.id, pending_status: 'processing' });
  });

  router.post('/dishes/:id/publish', async (req, res, next) => {
    try {
      const dish = await db.prepare('SELECT id, pending_status FROM dishes WHERE id = ?').get(req.params.id);
      if (!dish) return res.status(404).json({ error: 'Plato no encontrado' });
      if (dish.pending_status !== 'ready') return res.status(409).json({ error: 'El modelo nuevo todavía no está listo' });
      await publishPendingDish(db, dish.id);
      res.json(await db.prepare('SELECT id, name, status, pending_status FROM dishes WHERE id = ?').get(dish.id));
    } catch (err) {
      next(err);
    }
  });

  router.post('/dishes/:id/glb', glbUpload.single('glb'), async (req, res, next) => {
    try {
      const dish = await db.prepare('SELECT id, pending_photo_path, pending_status FROM dishes WHERE id = ?').get(req.params.id);
      if (!dish) return res.status(404).json({ error: 'Plato no encontrado' });
      if (!dish.pending_photo_path) return res.status(409).json({ error: 'El plato no tiene una foto pendiente' });
      if (dish.pending_status === 'processing') return res.status(409).json({ error: 'Ya se está generando' });
      if (!req.file) return res.status(400).json({ error: 'Falta el archivo .glb' });
      await attachPendingGlb(db, dish.id, req.file.buffer);
      res.json({ id: dish.id, pending_status: 'ready' });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/dishes/:id', async (req, res, next) => {
    try {
      const dish = await db.prepare('SELECT id, pending_status FROM dishes WHERE id = ?').get(req.params.id);
      if (!dish) return res.status(404).json({ error: 'Plato no encontrado' });
      if (dish.pending_status === 'processing') return res.status(409).json({ error: 'El plato se está generando' });
      await deleteDish(db, dish.id);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  router.get('/dishes/:id', async (req, res) => {
    const dish = await db.prepare('SELECT id, name, status, pending_status FROM dishes WHERE id = ?').get(req.params.id);
    if (!dish) return res.status(404).json({ error: 'Plato no encontrado' });
    res.json(dish);
  });

  return router;
}

module.exports = { adminRouter };
