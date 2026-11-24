const slug = location.pathname.split('/').filter(Boolean)[1];
const state = { dishes: [], category: null, query: '', heroIndex: 0 };

const el = {
  logoSlot: document.getElementById('logo-slot'),
  search: document.getElementById('search'),
  suggestions: document.getElementById('suggestions'),
  categories: document.getElementById('categories'),
  dishes: document.getElementById('dishes'),
  status: document.getElementById('status'),
  hero: document.getElementById('hero'),
  heroDots: document.getElementById('hero-dots'),
};

const normalize = CartaUI.normalize;
const HERO_INTERVAL_MS = 7000;
let heroTimer = null;

function categoriesOf(dishes) {
  return CartaUI.sortCategories(dishes.map((d) => d.category || 'Otros'));
}

function renderCategories() {
  el.categories.replaceChildren();
  for (const cat of [null, ...categoriesOf(state.dishes)]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cat-link' + (state.category === cat ? ' active' : '');
    btn.textContent = cat || 'Todo';
    btn.addEventListener('click', () => {
      state.category = cat;
      render();
      window.scrollTo({ top: el.dishes.offsetTop - 140, behavior: 'smooth' });
    });
    el.categories.append(btn);
  }
}

function visibleDishes() {
  const q = normalize(state.query).trim();
  return state.dishes.filter((d) => {
    if (state.category && (d.category || 'Otros') !== state.category) return false;
    return !q || normalize(`${d.name} ${d.description} ${d.category}`).includes(q);
  });
}

function dishCard(d) {
  const card = document.createElement('a');
  card.className = 'card';
  card.href = `/item/${d.id}`;

  const media = document.createElement('div');
  media.className = 'card-media';
  if (d.photo_url) {
    const img = document.createElement('img');
    img.className = 'card-photo';
    img.src = d.photo_url;
    img.alt = d.name;
    img.loading = 'lazy';
    img.decoding = 'async';
    media.append(img);
  }
  if (d.glb_url) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = '3D · AR';
    media.append(badge);
  }

  const body = document.createElement('div');
  body.className = 'card-body';
  const title = document.createElement('h3');
  title.textContent = d.name;
  const desc = document.createElement('p');
  desc.textContent = d.description || '';
  const rating = document.createElement('div');
  rating.className = 'rating-line';
  rating.append(CartaUI.stars(d.rating_avg), document.createTextNode(` ${CartaUI.ratingLabel(d.rating_avg, d.rating_count)}`));
  const foot = document.createElement('div');
  foot.className = 'card-foot';
  const price = document.createElement('span');
  price.className = 'price';
  price.textContent = CartaUI.formatPrice(d.price);
  const cta = document.createElement('span');
  cta.className = 'card-cta';
  cta.textContent = d.glb_url ? 'Ver en 3D →' : 'Ver plato →';
  foot.append(price, cta);
  body.append(title, desc, rating, foot);

  card.append(media, body);
  return card;
}

function renderDishes() {
  const dishes = visibleDishes();
  el.dishes.replaceChildren();
  el.status.hidden = dishes.length > 0;
  el.status.textContent = 'No encontramos platos que coincidan con tu búsqueda.';

  for (const cat of categoriesOf(dishes)) {
    const group = dishes.filter((d) => (d.category || 'Otros') === cat);
    const section = document.createElement('section');
    section.className = 'category';
    const title = document.createElement('h2');
    title.className = 'category-title';
    title.textContent = cat;
    const count = document.createElement('span');
    count.className = 'category-count';
    count.textContent = group.length === 1 ? '1 plato' : `${group.length} platos`;
    title.append(count);
    const grid = document.createElement('div');
    grid.className = 'grid';
    grid.append(...group.map(dishCard));
    section.append(title, grid);
    el.dishes.append(section);
  }
}

function suggestionsFor(q) {
  const matches = state.dishes.filter((d) => {
    const name = normalize(d.name);
    return name.startsWith(q) || name.split(/[\s\-/()]+/).some((word) => word.startsWith(q));
  });
  matches.sort((a, b) => normalize(b.name).startsWith(q) - normalize(a.name).startsWith(q));
  return matches.slice(0, 6);
}

function renderSuggestions() {
  const q = normalize(state.query).trim();
  const matches = q ? suggestionsFor(q) : [];
  el.suggestions.replaceChildren(...matches.map((d) => {
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.href = `/item/${d.id}`;
    const name = document.createElement('span');
    name.textContent = d.name;
    const price = document.createElement('span');
    price.className = 'price';
    price.textContent = CartaUI.formatPrice(d.price);
    link.append(name, price);
    li.append(link);
    return li;
  }));
  el.suggestions.hidden = matches.length === 0;
}

function moveSuggestion(step) {
  const links = [...el.suggestions.querySelectorAll('a')];
  if (!links.length) return;
  const current = links.findIndex((a) => a.classList.contains('active'));
  const next = (current + step + links.length) % links.length;
  links.forEach((a, i) => a.classList.toggle('active', i === next));
}

function setupSearch() {
  el.search.addEventListener('input', (e) => {
    state.query = e.target.value;
    renderDishes();
    renderSuggestions();
  });
  el.search.addEventListener('focus', renderSuggestions);
  el.search.addEventListener('blur', () => { el.suggestions.hidden = true; });
  el.search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      el.suggestions.hidden = true;
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (el.suggestions.hidden) return;
      e.preventDefault();
      moveSuggestion(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter' && !el.suggestions.hidden) {
      e.preventDefault();
      const links = el.suggestions.querySelectorAll('a');
      const active = el.suggestions.querySelector('a.active') || links[0];
      if (active) active.click();
    }
  });
  el.suggestions.addEventListener('mousedown', (e) => e.preventDefault());
}

function showHero(index) {
  const slides = [...el.hero.querySelectorAll('.slide')];
  state.heroIndex = (index + slides.length) % slides.length;
  slides.forEach((slide, i) => slide.classList.toggle('active', i === state.heroIndex));
  [...el.heroDots.children].forEach((dot, i) => dot.classList.toggle('active', i === state.heroIndex));
}

function restartHeroTimer() {
  clearInterval(heroTimer);
  heroTimer = setInterval(() => showHero(state.heroIndex + 1), HERO_INTERVAL_MS);
}

function setupHero() {
  const count = el.hero.querySelectorAll('.slide').length;
  el.heroDots.replaceChildren(...Array.from({ length: count }, (_, i) => {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.setAttribute('aria-label', `Ir a la diapositiva ${i + 1}`);
    dot.addEventListener('click', () => { showHero(i); restartHeroTimer(); });
    return dot;
  }));

  const go = (delta) => { showHero(state.heroIndex + delta); restartHeroTimer(); };
  document.getElementById('hero-prev').addEventListener('click', () => go(-1));
  document.getElementById('hero-next').addEventListener('click', () => go(1));

  showHero(0);
  restartHeroTimer();
}

function render() {
  renderCategories();
  renderDishes();
}

async function load() {
  try {
    const [restaurant, dishes] = await Promise.all([
      fetch(`/api/restaurants/${slug}`).then((r) => {
        if (!r.ok) throw new Error('Restaurante no encontrado');
        return r.json();
      }),
      fetch(`/api/restaurants/${slug}/dishes`).then((r) => r.json()),
    ]);
    document.title = `${restaurant.name} · Carta`;
    el.logoSlot.replaceChildren(CartaUI.logo(restaurant.name, `/menu/${slug}`));
    state.dishes = dishes;
    setupSearch();
    setupHero();
    render();
  } catch (err) {
    el.status.hidden = false;
    el.status.textContent = err.message;
  }
}

load();
