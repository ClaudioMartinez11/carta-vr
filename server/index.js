const path = require('node:path');
const fs = require('node:fs');
const { pipeline } = require('node:stream/promises');

const ENV_FILE = path.join(__dirname, '..', '.env');
if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const express = require('express');
const { openDatabase } = require('./db');
const { menuRouter } = require('./routes/menu');
const { adminRouter } = require('./routes/admin');
const { restaurantRouter } = require('./routes/restaurant');
const { DATA_DIR } = require('./pipeline');
const storage = require('./services/storage');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function createApp(db) {
  const app = express();

  app.use(express.static(PUBLIC_DIR));
  app.use('/media/dishes', (req, res, next) => {
    if (req.path.endsWith('/card.webp') && req.query.v) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
    next();
  });
  // Solo se exponen los medios de platos; carta.db y otros archivos quedan privados.
  if (storage.remoteStorage) {
    app.use('/media/dishes', async (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      const dishesDir = path.resolve(DATA_DIR, 'dishes');
      const filePath = path.resolve(dishesDir, `.${req.path}`);
      if (!filePath.startsWith(`${dishesDir}${path.sep}`)) return res.sendStatus(404);
      try {
        const object = await storage.getObject(filePath);
        if (object.ContentType) res.type(object.ContentType);
        if (object.ContentLength) res.setHeader('Content-Length', object.ContentLength);
        if (req.method === 'HEAD') return res.end();
        await pipeline(object.Body, res);
      } catch (err) {
        if (err.code === 'ENOENT') return next();
        next(err);
      }
    });
  } else {
    app.use('/media/dishes', express.static(path.join(DATA_DIR, 'dishes'), {
      dotfiles: 'deny',
      setHeaders(res, filePath) {
        if (filePath.endsWith('.usdz')) res.type('model/vnd.usdz+zip');
        if (filePath.endsWith('.glb')) res.type('model/gltf-binary');
      },
    }));
  }

  app.use('/api', menuRouter(db));
  app.use('/api/admin', adminRouter(db, { publicBaseUrl: PUBLIC_BASE_URL }));
  app.use('/api/restaurant', restaurantRouter(db, { publicBaseUrl: PUBLIC_BASE_URL }));

  app.get('/menu/:slug', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'menu.html')));
  app.get('/item/:id', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'item.html')));
  app.get('/admin', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'admin.html')));
  app.get('/restaurant/:slug', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'restaurant.html')));

  app.use((err, req, res, next) => {
    console.error(err);
    if (res.headersSent) return next(err);
    res.status(500).json({ error: err.message || 'Error interno' });
  });

  return app;
}

if (require.main === module) {
  Promise.resolve()
    .then(() => openDatabase())
    .then((db) => createApp(db).listen(PORT, () => {
      console.log(`Carta VR en ${PUBLIC_BASE_URL}`);
    }))
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}

module.exports = { createApp };
