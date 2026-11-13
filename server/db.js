const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'carta.db');

const DISH_COLUMNS_ADDED = [
  ['updated_at', 'TEXT'],
  ['pending_photo_path', 'TEXT'],
  ['pending_texture_path', 'TEXT'],
  ['pending_glb_path', 'TEXT'],
  ['pending_usdz_path', 'TEXT'],
  ['pending_circle', 'TEXT'],
  ['pending_status', 'TEXT CHECK (pending_status IN (\'processing\', \'ready\', \'failed\'))'],
  ['real_height_cm', 'REAL'],
  ['is_pizza', 'INTEGER NOT NULL DEFAULT 0'],
];

function migrate(db) {
  const existing = new Set(db.prepare('PRAGMA table_info(dishes)').all().map((c) => c.name));
  for (const [name, definition] of DISH_COLUMNS_ADDED) {
    if (!existing.has(name)) db.exec(`ALTER TABLE dishes ADD COLUMN ${name} ${definition}`);
  }
}

function openDatabase(file = DB_PATH) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS restaurants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS dishes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      restaurant_id INTEGER NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT,
      price REAL,
      category TEXT,
      plate_diameter_cm REAL NOT NULL,
      photo_path TEXT,
      texture_path TEXT,
      glb_path TEXT,
      usdz_path TEXT,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'processing', 'published', 'failed')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dish_id INTEGER NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      comment TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_reviews_dish ON reviews(dish_id, id DESC);
  `);
  migrate(db);
  return db;
}

module.exports = { openDatabase, DB_PATH };
