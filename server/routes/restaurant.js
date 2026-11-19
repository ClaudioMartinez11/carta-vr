const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');
const { createDraftDish, savePendingPhoto, deleteDish } = require('../pipeline');
const { parseCircle } = require('./circle');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

function requireRestaurant(req, res, next) {
  const expected = process.env.RESTAURANT_PASSWORD;
  if (!expected) return res.status(500).json({ error: 'RESTAURANT_PASSWORD no está configurada' });
  if (req.get('x-restaurant-password') !== expected) return res.status(401).json({ error: 'No autorizado' });
  next();
}

function photoUrl(id, updatedAt) {
  return `/media/dishes/${id}/photo.jpg${updatedAt ? `?v=${encodeURIComponent(updatedAt)}` : ''}`;
}

function pendingPhotoUrl(id, updatedAt) {
  return `/media/dishes/${id}/pending/photo.jpg${updatedAt ? `?v=${encodeURIComponent(updatedAt)}` : ''}`;
}

function toDashboardDish(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    price: row.price,
    category: row.category,
    plate_diameter_cm: row.plate_diameter_cm,
    status: row.status,
    pending_status: row.pending_status,
    photo_url: row.photo_path ? photoUrl(row.id, row.updated_at) : null,
    pending_photo_url: row.pending_photo_path ? pendingPhotoUrl(row.id, row.updated_at) : null,
  };
}

function restaurantRouter(db, { publicBaseUrl }) {
  const router = express.Router();
  router.use(requireRestaurant);

  router.param('slug', (req, res, next, slug) => {
    Promise.resolve(db.prepare('SELECT id, slug FROM restaurants WHERE slug = ?').get(slug))
      .then((restaurant) => {
        if (!restaurant) return res.status(404).json({ error: 'Restaurante no encontrado' });
        req.restaurant = restaurant;
        next();
      })
      .catch(next);
  });

  async function ownDish(req, res) {
    const dish = await db.prepare('SELECT * FROM dishes WHERE id = ? AND restaurant_id = ?').get(req.params.id, req.restaurant.id);
    if (!dish) res.status(404).json({ error: 'Plato no encontrado' });
    return dish;
  }

  router.get('/:slug/qr', async (req, res, next) => {
    try {
      const png = await QRCode.toBuffer(`${publicBaseUrl}/menu/${req.restaurant.slug}`, { width: 512 });
      res.type('png').send(png);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:slug/dishes', async (req, res) => {
    const rows = (await db.prepare(`
      SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY category, name
    `).all(req.restaurant.id)).map(toDashboardDish);
    res.json({
      published: rows.filter((d) => d.status === 'published' && !d.pending_photo_url),
      draft: rows.filter((d) => d.status === 'draft'),
      replacements: rows.filter((d) => d.status === 'published' && d.pending_photo_url),
    });
  });

  router.post('/:slug/dishes', upload.single('photo'), async (req, res, next) => {
    try {
      if (!req.file || !req.file.mimetype.startsWith('image/')) {
        return res.status(400).json({ error: 'Subí una foto del plato' });
      }
      const { name, description, price, category, volume, unit, container, pizza } = req.body;
      if (!name) return res.status(400).json({ error: 'name es obligatorio' });
      const circle = parseCircle(req.body.circle);
      const id = await createDraftDish(db, {
        restaurantId: req.restaurant.id, name, description, price, category, volume, unit, container, pizza: pizza === '1',
      });
      await savePendingPhoto(db, id, req.file.buffer, circle);
      res.status(201).json(toDashboardDish(await db.prepare('SELECT * FROM dishes WHERE id = ?').get(id)));
    } catch (err) {
      next(err);
    }
  });

  router.post('/:slug/dishes/:id/replacement', upload.single('photo'), async (req, res, next) => {
    try {
      const dish = await ownDish(req, res);
      if (!dish) return;
      if (dish.status !== 'published') return res.status(409).json({ error: 'Solo se puede reemplazar un plato publicado' });
      if (dish.pending_status === 'processing') return res.status(409).json({ error: 'El modelo nuevo se está generando' });
      if (!req.file || !req.file.mimetype.startsWith('image/')) {
        return res.status(400).json({ error: 'Subí una foto del plato' });
      }
      const circle = parseCircle(req.body.circle);
      await savePendingPhoto(db, dish.id, req.file.buffer, circle);
      res.status(201).json(toDashboardDish(await db.prepare('SELECT * FROM dishes WHERE id = ?').get(dish.id)));
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:slug/dishes/:id', async (req, res, next) => {
    try {
      const dish = await ownDish(req, res);
      if (!dish) return;
      if (dish.pending_status === 'processing') return res.status(409).json({ error: 'El modelo nuevo se está generando' });
      await deleteDish(db, dish.id);
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { restaurantRouter };
