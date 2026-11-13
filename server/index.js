const path = require('node:path');
const fs = require('node:fs');

const ENV_FILE = path.join(__dirname, '..', '.env');
if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const express = require('express');
const { openDatabase } = require('./db');
const { menuRouter } = require('./routes/menu');
const { adminRouter } = require('./routes/admin');
const { restaurantRouter } = require('./routes/restaurant');
const { DATA_DIR } = require('./pipeline');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function createApp(db) {
  const app = express();

  app.use(express.static(PUBLIC_DIR));
  // Solo se expone data/dishes; carta.db y demás archivos de data/ quedan privados.
  app.use('/media/dishes', express.static(path.join(DATA_DIR, 'dishes'), {
    dotfiles: 'deny',
    setHeaders(res, filePath) {
      if (filePath.endsWith('.usdz')) res.type('model/vnd.usdz+zip');
      if (filePath.endsWith('.glb')) res.type('model/gltf-binary');
    },
  }));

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
  const db = openDatabase();
  createApp(db).listen(PORT, () => {
    console.log(`Carta VR en ${PUBLIC_BASE_URL}`);
  });
}

module.exports = { createApp };
