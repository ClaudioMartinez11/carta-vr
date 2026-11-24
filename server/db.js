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

function migrateSqlite(db) {
  const existing = new Set(db.prepare('PRAGMA table_info(dishes)').all().map((c) => c.name));
  for (const [name, definition] of DISH_COLUMNS_ADDED) {
    if (!existing.has(name)) db.exec(`ALTER TABLE dishes ADD COLUMN ${name} ${definition}`);
  }
}

function openSqliteDatabase(file) {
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
  migrateSqlite(db);
  return db;
}

function postgresQuery(sql) {
  let parameter = 0;
  return sql
    .replace(/datetime\('now'\)/gi, 'CURRENT_TIMESTAMP::text')
    .replace(/\?/g, () => `$${++parameter}`);
}

function createPostgresDatabase(pool) {
  return {
    close() {
      return pool.end();
    },
    prepare(sql) {
      const query = postgresQuery(sql);
      return {
        async get(...params) {
          const result = await pool.query(query, params);
          return result.rows[0];
        },
        async all(...params) {
          const result = await pool.query(query, params);
          return result.rows;
        },
        async run(...params) {
          const isInsert = /^\s*INSERT\b/i.test(query);
          const result = await pool.query(
            isInsert && !/\bRETURNING\b/i.test(query) ? `${query} RETURNING id` : query,
            params,
          );
          return { lastInsertRowid: result.rows[0] && result.rows[0].id, changes: result.rowCount };
        },
      };
    },
  };
}

async function openPostgresPool(connectionString) {
  const { Pool, types } = require('pg');
  types.setTypeParser(20, Number);
  types.setTypeParser(1700, Number);
  const pool = new Pool({ connectionString, max: 3 });
  await pool.query(`
    CREATE TABLE IF NOT EXISTS restaurants (
      id BIGSERIAL PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP::text
    );
    CREATE TABLE IF NOT EXISTS dishes (
      id BIGSERIAL PRIMARY KEY,
      restaurant_id BIGINT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT,
      price DOUBLE PRECISION,
      category TEXT,
      plate_diameter_cm DOUBLE PRECISION NOT NULL,
      photo_path TEXT,
      texture_path TEXT,
      glb_path TEXT,
      usdz_path TEXT,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'processing', 'published', 'failed')),
      pending_photo_path TEXT,
      pending_texture_path TEXT,
      pending_glb_path TEXT,
      pending_usdz_path TEXT,
      pending_circle TEXT,
      pending_status TEXT CHECK (pending_status IN ('processing', 'ready', 'failed')),
      real_height_cm DOUBLE PRECISION,
      is_pizza INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP::text,
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS reviews (
      id BIGSERIAL PRIMARY KEY,
      dish_id BIGINT NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      comment TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP::text
    );
    CREATE INDEX IF NOT EXISTS idx_reviews_dish ON reviews(dish_id, id DESC);
  `);
  await pool.query(
    "INSERT INTO restaurants (slug, name) VALUES ('demo', 'Demo') ON CONFLICT (slug) DO NOTHING",
  );
  for (const [name, definition] of DISH_COLUMNS_ADDED) {
    const type = definition
      .replace(/\bREAL\b/g, 'DOUBLE PRECISION');
    await pool.query(`ALTER TABLE dishes ADD COLUMN IF NOT EXISTS ${name} ${type}`);
  }

  return pool;
}

async function openPostgresDatabase(connectionString) {
  return createPostgresDatabase(await openPostgresPool(connectionString));
}

function openDatabase(file = DB_PATH) {
  if (file === ':memory:') return openSqliteDatabase(file);
  if (process.env.REQUIRE_DATABASE_URL === 'true' && !process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL no está configurada');
  }
  if (process.env.DATABASE_URL) return openPostgresDatabase(process.env.DATABASE_URL);
  return openSqliteDatabase(file);
}

module.exports = { createPostgresDatabase, openDatabase, openPostgresPool, DB_PATH, postgresQuery };
