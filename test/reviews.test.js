const test = require('node:test');
const assert = require('node:assert/strict');
const { hasProfanity, hasLink } = require('../server/services/profanity');
const { openDatabase } = require('../server/db');
const { createApp } = require('../server/index');

test('el filtro bloquea insultos con variantes y deja pasar texto normal', () => {
  const blocked = ['Esto es una mierda', 'qué PUTA madre', 'm1erd4', 'puuuuta', 'p.u.t.a', 'p u t a', 'what the fuck', 'sos un forro', 'la concha de tu madre', 'hijo de puta', 'IDIOTAS'];
  for (const text of blocked) assert.equal(hasProfanity(text), true, `debería bloquear: ${text}`);

  const allowed = [
    'Muy rica la milanesa, súper recomendable', 'Las medialunas con almíbar están espectaculares',
    'Lo pedí en la computadora del local', 'Un foro de comida', 'Buen clase y puntualidad', 'Excelente atención, volveré',
    'Pasé por el aeropuerto', 'Está de 10, un 5 estrellas', 'Cuesta 4,50 y vale cada peso',
  ];
  for (const text of allowed) assert.equal(hasProfanity(text), false, `no debería bloquear: ${text}`);
});

test('hasLink detecta enlaces y dominios', () => {
  assert.equal(hasLink('mirá https://ejemplo.com/oferta'), true);
  assert.equal(hasLink('entrá a www.algo.net'), true);
  assert.equal(hasLink('pedí en promo.com ya'), true);
  assert.equal(hasLink('Muy rico, 10 puntos.'), false);
});

async function withServer(fn) {
  const db = openDatabase(':memory:');
  const restaurant = db.prepare("INSERT INTO restaurants (slug, name) VALUES ('demo', 'Donuts Bar')").run();
  db.prepare(`INSERT INTO dishes (restaurant_id, name, category, plate_diameter_cm, status)
              VALUES (?, 'Donut', 'Postres', 20, 'published')`).run(restaurant.lastInsertRowid);
  db.prepare(`INSERT INTO dishes (restaurant_id, name, category, plate_diameter_cm, status)
              VALUES (?, 'Borrador', 'Postres', 20, 'draft')`).run(restaurant.lastInsertRowid);
  const server = createApp(db).listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  try {
    await fn(base);
  } finally {
    server.close();
    db.close();
  }
}

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) });

test('reseñas: se guardan con estrellas, conservan tildes y actualizan el promedio', async () => {
  await withServer(async (base) => {
    let res = await post(`${base}/dishes/1/reviews`, { rating: 5, author: 'María', comment: 'Riquísimo, el glaseado está perfecto' });
    assert.equal(res.status, 201);
    res = await post(`${base}/dishes/1/reviews`, { rating: 4 });
    assert.equal(res.status, 201);
    assert.equal((await res.json()).author, 'Anónimo');

    const data = await (await fetch(`${base}/dishes/1/reviews`)).json();
    assert.equal(data.count, 2);
    assert.equal(data.average, 4.5);
    assert.equal(data.reviews[1].author, 'María');
    assert.equal(data.reviews[1].comment, 'Riquísimo, el glaseado está perfecto');

    const dishes = await (await fetch(`${base}/restaurants/demo/dishes`)).json();
    assert.equal(dishes.length, 1);
    assert.equal(dishes[0].rating_avg, 4.5);
    assert.equal(dishes[0].rating_count, 2);
  });
});

test('reseñas: rechaza malas palabras, enlaces, puntajes inválidos y platos no publicados', async () => {
  await withServer(async (base) => {
    let res = await post(`${base}/dishes/1/reviews`, { rating: 3, comment: 'esto es una mierda' });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /palabras no permitidas/);

    res = await post(`${base}/dishes/1/reviews`, { rating: 3, author: 'pelotudo' });
    assert.equal(res.status, 400);

    res = await post(`${base}/dishes/1/reviews`, { rating: 3, comment: 'visitá www.spam.com' });
    assert.equal(res.status, 400);

    for (const rating of [0, 6, 2.5, 'x', undefined]) {
      res = await post(`${base}/dishes/1/reviews`, { rating });
      assert.equal(res.status, 400, `rating ${rating}`);
    }

    res = await post(`${base}/dishes/1/reviews`, { rating: 3, comment: 'a'.repeat(501) });
    assert.equal(res.status, 400);

    res = await post(`${base}/dishes/2/reviews`, { rating: 5 });
    assert.equal(res.status, 404);

    assert.equal((await (await fetch(`${base}/dishes/1/reviews`)).json()).count, 0);
  });
});

test('reseñas: limita el envío repetido desde una misma conexión', async () => {
  await withServer(async (base) => {
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await post(`${base}/dishes/1/reviews`, { rating: 5 })).status);
    assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429]);
  });
});
