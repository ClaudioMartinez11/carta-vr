const $ = (id) => document.getElementById(id);
const loginStatus = $('login-status');
const dishStatus = $('dish-status');
const pendingStatus = $('pending-status');
const publishedList = $('published-list');
const publishedStatus = $('published-status');
const pendingList = $('pending-list');
const replacementList = $('replacement-list');
const replacementStatus = $('replacement-status');
const dishForm = $('dish-form');
const crop = setupCrop(dishForm);
let pollTimer = null;

const PENDING_LABEL = {
  processing: 'Generando…',
  ready: 'Lista para publicar',
  failed: 'Falló la generación',
};

function password() {
  return sessionStorage.getItem('adminPassword');
}

async function api(path, options = {}) {
  const headers = { 'x-admin-password': password(), ...(options.headers || {}) };
  const res = await fetch(`/api/admin${path}`, { ...options, headers });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Error ${res.status}`);
  return body;
}

$('login-btn').addEventListener('click', async () => {
  sessionStorage.setItem('adminPassword', $('password').value);
  try {
    await api('/check');
    $('login').hidden = true;
    $('panel').hidden = false;
    loadAll();
    loadCategories();
    loadQr();
  } catch (err) {
    sessionStorage.removeItem('adminPassword');
    loginStatus.textContent = err.message;
  }
});

async function loadCategories() {
  const picker = $('category-picker');
  try {
    CartaUI.categoryPicker(picker, await api('/categories'), CartaUI.selectedCategory(picker));
  } catch (err) {
    dishStatus.textContent = err.message;
  }
}

async function loadQr() {
  const status = $('qr-status');
  try {
    const res = await fetch('/api/admin/restaurants/demo/qr', { headers: { 'x-admin-password': password() } });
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

dishForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  form.set('circle', crop.circle());
  dishStatus.textContent = 'Guardando plato…';
  try {
    const dish = await api('/dishes', { method: 'POST', body: form });
    dishStatus.textContent = `${dish.name} guardado. Aparece en pendientes.`;
    dishForm.reset();
    crop.reset();
    loadAll();
    loadCategories();
  } catch (err) {
    dishStatus.textContent = err.message;
  }
});

function button(label, onClick, { danger = false, disabled = false } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.disabled = disabled;
  if (danger) b.className = 'danger';
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

function publishedRow(dish) {
  const li = document.createElement('li');
  li.append(`${dish.name} (${dish.restaurant_slug}) `);
  li.append(button('Eliminar de la carta', () => {
    if (!confirm(`¿Quitar ${dish.name} de la carta? Se borra el plato y su modelo.`)) return;
    runAction(`/dishes/${dish.id}`, `Eliminando ${dish.name}…`, { method: 'DELETE', status: publishedStatus });
  }, { danger: true }));
  return li;
}

function pendingRow(dish) {
  const li = document.createElement('li');
  const kind = dish.status === 'published' ? 'Reemplazo' : 'Plato nuevo';
  const state = dish.pending_status ? PENDING_LABEL[dish.pending_status] : 'Sin convertir';
  li.append(`${dish.name} (${dish.restaurant_slug}) · ${kind} · ${state} `);

  if (dish.pending_status === 'processing') {
    li.append(button('Generando…', null, { disabled: true }));
  } else if (dish.pending_status === 'ready') {
    li.append(button('Publicar', () => runAction(`/dishes/${dish.id}/publish`, `${dish.name} publicado`)));
  } else {
    const label = dish.pending_status === 'failed' ? 'Reintentar 3D' : 'Generar 3D';
    li.append(button(label, () => runAction(`/dishes/${dish.id}/generate`, `Generando ${dish.name}…`)));
    li.append(button('Generar y publicar', () => runAction(
      `/dishes/${dish.id}/generate`,
      `Generando ${dish.name} para publicarlo…`,
      { body: { publish: true } },
    )));
  }

  const glbInput = document.createElement('input');
  glbInput.type = 'file';
  glbInput.accept = '.glb,model/gltf-binary';
  glbInput.hidden = true;
  glbInput.addEventListener('change', () => {
    const file = glbInput.files[0];
    glbInput.value = '';
    if (!file) return;
    const form = new FormData();
    form.set('glb', file);
    runAction(`/dishes/${dish.id}/glb`, `Subiendo modelo de ${dish.name}…`, { body: form });
  });
  li.append(glbInput, button('Subir modelo .glb', () => glbInput.click(), {
    disabled: dish.pending_status === 'processing',
  }));

  if (dish.status !== 'published') {
    li.append(button('Eliminar', () => {
      if (!confirm(`¿Eliminar ${dish.name}? Se borran el plato y su foto.`)) return;
      runAction(`/dishes/${dish.id}`, `Eliminando ${dish.name}…`, { method: 'DELETE' });
    }, { danger: true, disabled: dish.pending_status === 'processing' }));
  }
  return li;
}

async function loadAll() {
  clearTimeout(pollTimer);
  try {
    const [pending, published] = await Promise.all([api('/dishes/pending'), api('/dishes/published')]);
    publishedList.replaceChildren(...published.map(publishedRow));
    publishedStatus.textContent = published.length ? '' : 'Todavía no hay platos en la carta.';
    const newDishes = pending.filter((d) => d.status !== 'published');
    const replacements = pending.filter((d) => d.status === 'published');
    pendingList.replaceChildren(...newDishes.map(pendingRow));
    pendingStatus.textContent = newDishes.length ? '' : 'No hay platos pendientes.';
    replacementList.replaceChildren(...replacements.map(pendingRow));
    replacementStatus.textContent = replacements.length ? '' : 'No hay reemplazos pendientes.';
    if (pending.some((d) => d.pending_status === 'processing')) {
      pollTimer = setTimeout(loadAll, 5000);
    }
  } catch (err) {
    pendingStatus.textContent = err.message;
  }
}

async function runAction(path, message, { method = 'POST', body, status = pendingStatus } = {}) {
  status.textContent = message;
  let error = null;
  try {
    await api(path, {
      method,
      headers: body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {},
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    error = err.message;
  }
  await loadAll();
  loadCategories();
  if (error) status.textContent = error;
}
