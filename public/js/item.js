const id = location.pathname.split('/').filter(Boolean)[1];
const viewer = document.getElementById('viewer');
const arButton = document.getElementById('ar-button');
const arHint = document.getElementById('ar-hint');
const status = document.getElementById('status');

const form = document.getElementById('review-form');
const starInput = document.getElementById('star-input');
const authorInput = document.getElementById('review-author');
const commentInput = document.getElementById('review-comment');
const commentCount = document.getElementById('comment-count');
const message = document.getElementById('review-message');
const submitButton = document.getElementById('review-submit');
const reviewsList = document.getElementById('reviews-list');

const AUTHOR_KEY = 'carta:author';
let selectedRating = 0;

async function load() {
  try {
    const res = await fetch(`/api/dishes/${id}`);
    if (!res.ok) throw new Error('Plato no encontrado');
    const dish = await res.json();

    document.title = `${dish.name} · ${dish.restaurant_name}`;
    document.getElementById('logo-slot').replaceChildren(CartaUI.logo(dish.restaurant_name, `/menu/${dish.restaurant_slug}`));
    document.getElementById('back').href = `/menu/${dish.restaurant_slug}`;
    document.getElementById('dish-name').textContent = dish.name;
    document.getElementById('dish-desc').textContent = dish.description || '';
    document.getElementById('dish-price').textContent = CartaUI.formatPrice(dish.price);
    document.getElementById('info').hidden = false;
    document.getElementById('reviews').hidden = false;

    if (dish.glb_url) {
      viewer.src = dish.glb_url;
      if (dish.usdz_url) viewer.iosSrc = dish.usdz_url;
      viewer.alt = `Modelo 3D de ${dish.name}`;
      viewer.hidden = false;
      document.getElementById('viewer-tip').hidden = false;
    }
    status.hidden = true;
    loadReviews();
  } catch (err) {
    status.textContent = err.message;
  }
}

function renderSummary(average, count) {
  const box = document.getElementById('reviews-summary');
  const big = document.createElement('span');
  big.className = 'reviews-average';
  big.textContent = count ? average.toLocaleString('es-AR') : '–';
  const side = document.createElement('div');
  side.append(CartaUI.stars(average), document.createElement('br'));
  const label = document.createElement('span');
  label.className = 'note';
  label.textContent = count ? (count === 1 ? '1 reseña' : `${count} reseñas`) : 'Todavía no hay reseñas. ¡Sé el primero!';
  side.append(label);
  box.replaceChildren(big, side);

  const line = document.getElementById('dish-rating');
  line.replaceChildren(CartaUI.stars(average), document.createTextNode(` ${CartaUI.ratingLabel(average, count)}`));
}

function reviewItem(review) {
  const li = document.createElement('li');
  li.className = 'review';
  const head = document.createElement('div');
  head.className = 'review-head';
  const who = document.createElement('strong');
  who.textContent = review.author;
  const date = document.createElement('span');
  date.className = 'note';
  date.textContent = CartaUI.formatDate(review.created_at);
  head.append(who, CartaUI.stars(review.rating), date);
  li.append(head);
  if (review.comment) {
    const text = document.createElement('p');
    text.textContent = review.comment;
    li.append(text);
  }
  return li;
}

async function loadReviews() {
  const res = await fetch(`/api/dishes/${id}/reviews`);
  if (!res.ok) return;
  const data = await res.json();
  renderSummary(data.average, data.count);
  reviewsList.replaceChildren(...data.reviews.map(reviewItem));
}

function buildStarInput() {
  for (let value = 1; value <= 5; value++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'star-btn';
    btn.textContent = '★';
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', 'false');
    btn.setAttribute('aria-label', value === 1 ? '1 estrella' : `${value} estrellas`);
    btn.addEventListener('click', () => setRating(value));
    starInput.append(btn);
  }
}

function setRating(value) {
  selectedRating = value;
  [...starInput.children].forEach((btn, i) => {
    btn.classList.toggle('on', i < value);
    btn.setAttribute('aria-checked', String(i + 1 === value));
  });
}

function showMessage(text, kind) {
  message.textContent = text;
  message.className = `form-message ${kind}`;
  message.hidden = false;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!selectedRating) return showMessage('Elegí de 1 a 5 estrellas.', 'error');

  submitButton.disabled = true;
  try {
    const author = authorInput.value.trim();
    const res = await fetch(`/api/dishes/${id}/reviews`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ rating: selectedRating, author, comment: commentInput.value }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return showMessage(data.error || 'No se pudo publicar la reseña.', 'error');

    if (author) localStorage.setItem(AUTHOR_KEY, author);
    commentInput.value = '';
    commentCount.textContent = '0 / 500';
    setRating(0);
    showMessage('¡Gracias por tu reseña!', 'ok');
    await loadReviews();
  } catch {
    showMessage('No hay conexión. Probá de nuevo.', 'error');
  } finally {
    submitButton.disabled = false;
  }
});

commentInput.addEventListener('input', () => {
  commentCount.textContent = `${commentInput.value.length} / 500`;
});

viewer.addEventListener('load', () => {
  arButton.hidden = false;
  arHint.hidden = false;
});

arButton.addEventListener('click', () => {
  if (viewer.canActivateAR) viewer.activateAR();
  else {
    status.textContent = 'Para ver el plato en tu mesa abrí esta página desde tu celular (con conexión segura https).';
    status.hidden = false;
  }
});

viewer.addEventListener('ar-status', (event) => {
  if (event.detail.status === 'failed') {
    status.textContent = 'No se pudo abrir la cámara. Revisá que diste permiso a la cámara y probá de nuevo.';
    status.hidden = false;
  }
});

authorInput.value = localStorage.getItem(AUTHOR_KEY) || '';
buildStarInput();
load();
