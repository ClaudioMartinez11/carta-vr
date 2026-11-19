const express = require('express');
const { hasProfanity, hasLink } = require('../services/profanity');

const MAX_AUTHOR = 40;
const MAX_COMMENT = 500;
const REVIEWS_PER_PAGE = 50;
const RATE_LIMIT = { max: 5, windowMs: 10 * 60 * 1000 };

const DISH_COLUMNS = `
  id, name, description, price, category, plate_diameter_cm, photo_path, glb_path, usdz_path, updated_at,
  (SELECT ROUND(AVG(rating), 1) FROM reviews WHERE reviews.dish_id = dishes.id) AS rating_avg,
  (SELECT COUNT(*) FROM reviews WHERE reviews.dish_id = dishes.id) AS rating_count,
  (SELECT name FROM restaurants WHERE restaurants.id = dishes.restaurant_id) AS restaurant_name,
  (SELECT slug FROM restaurants WHERE restaurants.id = dishes.restaurant_id) AS restaurant_slug
`;

function toPublicDish(dish) {
  const { glb_path, usdz_path, photo_path, updated_at, ...rest } = dish;
  const v = updated_at ? `?v=${encodeURIComponent(updated_at)}` : '';
  return {
    ...rest,
    photo_url: photo_path ? `/media/dishes/${dish.id}/photo.jpg${v}` : null,
    glb_url: glb_path ? `/media/dishes/${dish.id}/model.glb${v}` : null,
    usdz_url: usdz_path ? `/media/dishes/${dish.id}/model.usdz${v}` : null,
  };
}

function createRateLimiter({ max, windowMs }) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    return true;
  };
}

function validateReview(body) {
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { error: 'Elegí de 1 a 5 estrellas.' };

  const author = String(body.author ?? '').trim().slice(0, MAX_AUTHOR) || 'Anónimo';
  const comment = String(body.comment ?? '').trim();
  if (comment.length > MAX_COMMENT) return { error: `El comentario puede tener hasta ${MAX_COMMENT} caracteres.` };

  if (hasProfanity(author) || hasProfanity(comment)) {
    return { error: 'Tu comentario contiene palabras no permitidas. Escribilo de nuevo sin insultos.' };
  }
  if (hasLink(author) || hasLink(comment)) return { error: 'No se permiten enlaces en los comentarios.' };

  return { review: { rating, author, comment } };
}

function menuRouter(db) {
  const router = express.Router();
  const allowReview = createRateLimiter(RATE_LIMIT);

  router.get('/restaurants/:slug', async (req, res) => {
    const restaurant = await db.prepare('SELECT id, slug, name FROM restaurants WHERE slug = ?').get(req.params.slug);
    if (!restaurant) return res.status(404).json({ error: 'Restaurante no encontrado' });
    res.json(restaurant);
  });

  router.get('/restaurants/:slug/dishes', async (req, res) => {
    const restaurant = await db.prepare('SELECT id FROM restaurants WHERE slug = ?').get(req.params.slug);
    if (!restaurant) return res.status(404).json({ error: 'Restaurante no encontrado' });
    const dishes = await db.prepare(`
      SELECT ${DISH_COLUMNS}
      FROM dishes
      WHERE restaurant_id = ? AND status = 'published'
      ORDER BY category, name
    `).all(restaurant.id);
    res.json(dishes.map(toPublicDish));
  });

  router.get('/dishes/:id', async (req, res) => {
    const dish = await db.prepare(`
      SELECT ${DISH_COLUMNS}
      FROM dishes
      WHERE id = ? AND status = 'published'
    `).get(req.params.id);
    if (!dish) return res.status(404).json({ error: 'Plato no encontrado' });
    res.json(toPublicDish(dish));
  });

  router.get('/dishes/:id/reviews', async (req, res) => {
    const dish = await db.prepare("SELECT id FROM dishes WHERE id = ? AND status = 'published'").get(req.params.id);
    if (!dish) return res.status(404).json({ error: 'Plato no encontrado' });
    const summary = await db.prepare('SELECT ROUND(AVG(rating), 1) AS average, COUNT(*) AS count FROM reviews WHERE dish_id = ?').get(dish.id);
    const reviews = await db.prepare(`
      SELECT id, author, rating, comment, created_at FROM reviews
      WHERE dish_id = ? ORDER BY id DESC LIMIT ?
    `).all(dish.id, REVIEWS_PER_PAGE);
    res.json({ average: summary.average, count: summary.count, reviews });
  });

  router.post('/dishes/:id/reviews', express.json({ limit: '10kb' }), async (req, res) => {
    const dish = await db.prepare("SELECT id FROM dishes WHERE id = ? AND status = 'published'").get(req.params.id);
    if (!dish) return res.status(404).json({ error: 'Plato no encontrado' });

    const { review, error } = validateReview(req.body || {});
    if (error) return res.status(400).json({ error });
    if (!allowReview(req.ip)) {
      return res.status(429).json({ error: 'Enviaste muchas reseñas seguidas. Probá de nuevo en unos minutos.' });
    }

    const { lastInsertRowid } = await db.prepare(
      'INSERT INTO reviews (dish_id, author, rating, comment) VALUES (?, ?, ?, ?)',
    ).run(dish.id, review.author, review.rating, review.comment);
    const saved = await db.prepare('SELECT id, author, rating, comment, created_at FROM reviews WHERE id = ?').get(lastInsertRowid);
    res.status(201).json(saved);
  });

  return router;
}

module.exports = { menuRouter };
