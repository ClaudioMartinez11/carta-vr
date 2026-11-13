const slug = location.pathname.split('/').filter(Boolean)[1];
const $ = (id) => document.getElementById(id);
$('view-menu').href = `/menu/${slug}`;
const loginStatus = $('login-status');
const publishedList = $('published-list');
const publishedFilter = $('published-filter');
const draftList = $('draft-list');
const replacementList = $('replacement-list');
const replacementSelect = $('replacement-dish');
const replacementStatus = $('replacement-status');
const dishStatus = $('dish-status');
const dishForm = $('dish-form');
const replacementForm = $('replacement-form');
const dishCrop = setupCrop(dishForm);
const replacementCrop = setupCrop(replacementForm);

fetch(`/api/restaurants/${slug}`)
  .then((res) => res.json())
  .then((restaurant) => $('logo-slot').replaceChildren(CartaUI.logo(restaurant.name, `/menu/${slug}`)));

const CONVERSION_LABEL = {
  processing: 'Convirtiendo a 3D…',
  ready: 'Lista, la publica el equipo',
  failed: 'Hubo un problema con la conversión. Avisá al equipo.',
};

function password() {
  return sessionStorage.getItem('restaurantPassword');
}

async function api(path, options = {}) {
  const headers = { 'x-restaurant-password': password(), ...(options.headers || {}) };
  const res = await fetch(`/api/restaurant/${slug}${path}`, { ...options, headers });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Error ${res.status}`);
  return body;
}

function dishItem(dish, detail, action) {
  const li = document.createElement('li');
  const thumb = document.createElement('img');
  thumb.className = 'dish-thumb';
  thumb.alt = dish.name;
  const src = dish.photo_url || dish.pending_photo_url;
  if (src) thumb.src = src;
  const text = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = dish.name;
  const info = document.createElement('p');
  info.className = 'note';
  info.textContent = detail;
  text.append(title, info);
  li.append(thumb, text);
  if (action) li.append(action);
  return li;
}

function removeButton(dish, status, label = 'Quitar de la carta') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'danger';
  button.textContent = label;
  button.addEventListener('click', async () => {
    if (!confirm(`¿Borrar ${dish.name}? Se eliminan el plato y sus archivos.`)) return;
    status.textContent = `Borrando ${dish.name}…`;
    try {
      await api(`/dishes/${dish.id}`, { method: 'DELETE' });
      await loadDishes();
      status.textContent = `${dish.name} borrado.`;
    } catch (err) {
      status.textContent = err.message;
    }
  });
  return button;
}

function renderLists(groups) {
  const picker = $('category-picker');
  CartaUI.categoryPicker(
    picker,
    groups.published.map((d) => d.category),
    CartaUI.selectedCategory(picker),
  );

  publishedDishes = groups.published;
  CartaUI.categoryPicker(
    publishedFilter,
    publishedDishes.map((d) => d.category),
    CartaUI.selectedCategory(publishedFilter),
    'Todas',
  );
  renderPublished();

  draftList.replaceChildren(...groups.draft.map((d) => dishItem(
    d,
    CONVERSION_LABEL[d.pending_status] || 'Esperando conversión 3D',
    removeButton(d, $('draft-status'), 'Borrar pendiente'),
  )));

  replacementList.replaceChildren(...groups.replacements.map((d) => dishItem(
    d,
    `Foto nueva: ${CONVERSION_LABEL[d.pending_status] || 'esperando conversión 3D'}. La carta muestra la anterior.`,
    removeButton(d, replacementStatus),
  )));

  replacementSelect.replaceChildren(...groups.published.concat(groups.replacements).map((d) => {
    const option = document.createElement('option');
    option.value = d.id;
    option.textContent = d.name;
    return option;
  }));
}

let publishedDishes = [];

function renderPublished() {
  const category = CartaUI.selectedCategory(publishedFilter);
  const visible = category ? publishedDishes.filter((d) => d.category === category) : publishedDishes;
  publishedList.replaceChildren(...visible.map((d) => dishItem(d, 'En la carta', removeButton(d, $('published-status')))));
  $('published-status').textContent = publishedDishes.length
    ? (visible.length ? '' : 'No hay platos publicados en esta categoría.')
    : 'Todavía no hay platos publicados.';
}

publishedFilter.addEventListener('change', renderPublished);

async function loadQr() {
  const status = $('qr-status');
  try {
    const res = await fetch(`/api/restaurant/${slug}/qr`, { headers: { 'x-restaurant-password': password() } });
    if (!res.ok) throw new Error(`Error ${res.status}`);
    const url = URL.createObjectURL(await res.blob());
    $('qr-image').src = url;
    $('qr-image').hidden = false;
    $('qr-download').href = url;
    $('qr-download').hidden = false;
  } catch (err) {
    status.textContent = err.message;
  }
}

async function loadDishes() {
  try {
    renderLists(await api('/dishes'));
  } catch (err) {
    $('published-status').textContent = err.message;
  }
}

$('login-btn').addEventListener('click', async () => {
  sessionStorage.setItem('restaurantPassword', $('password').value);
  try {
    await api('/dishes');
    $('login').hidden = true;
    $('panel').hidden = false;
    loadQr();
    loadDishes();
  } catch (err) {
    sessionStorage.removeItem('restaurantPassword');
    loginStatus.textContent = err.message;
  }
});

dishForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = new FormData(dishForm);
  form.set('circle', dishCrop.circle());
  dishStatus.textContent = 'Enviando plato…';
  try {
    const dish = await api('/dishes', { method: 'POST', body: form });
    dishStatus.textContent = `${dish.name} recibido. Quedó en pendientes de conversión.`;
    dishForm.reset();
    dishCrop.reset();
    loadDishes();
  } catch (err) {
    dishStatus.textContent = err.message;
  }
});

replacementForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = new FormData(replacementForm);
  form.set('circle', replacementCrop.circle());
  replacementStatus.textContent = 'Enviando reemplazo…';
  try {
    await api(`/dishes/${replacementSelect.value}/replacement`, { method: 'POST', body: form });
    replacementStatus.textContent = 'Reemplazo recibido. La carta seguirá mostrando el anterior hasta que se apruebe.';
    replacementForm.reset();
    replacementCrop.reset();
    loadDishes();
  } catch (err) {
    replacementStatus.textContent = err.message;
  }
});
