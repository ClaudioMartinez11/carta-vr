const CartaUI = (() => {
  const DONUT_ICON = `
    <svg class="logo-icon" viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r="22" fill="#c9975a"/>
      <circle cx="24" cy="24" r="17.5" fill="#4a2c1c"/>
      <circle cx="24" cy="24" r="6.5" fill="#15100c"/>
      <g stroke-width="2.4" stroke-linecap="round">
        <path d="M14 18l3 -1.6" stroke="#f1e7d8"/><path d="M31 12.5l3 1.6" stroke="#e0b073"/>
        <path d="M36 24.5l3 .4" stroke="#f1e7d8"/><path d="M31.5 35.5l2.6 -1.8" stroke="#e0b073"/>
        <path d="M18.5 37l1.2 -3" stroke="#f1e7d8"/><path d="M10.5 28.5l3 .8" stroke="#e0b073"/>
        <path d="M22 11l-.4 3.2" stroke="#e0b073"/>
      </g>
    </svg>`;

  function logo(name, href) {
    const link = document.createElement('a');
    link.className = 'logo';
    link.href = href || '/';
    link.setAttribute('aria-label', name);
    link.innerHTML = DONUT_ICON;
    const text = document.createElement('span');
    text.className = 'logo-text';
    const top = document.createElement('small');
    top.textContent = 'Carta digital';
    const main = document.createElement('strong');
    main.textContent = name;
    text.append(top, main);
    link.append(text);
    return link;
  }

  function formatPrice(price) {
    if (price == null) return '';
    return `$${price.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function stars(value) {
    const el = document.createElement('span');
    el.className = 'stars';
    el.style.setProperty('--pct', `${Math.max(0, Math.min(5, value || 0)) * 20}%`);
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', `${value || 0} de 5 estrellas`);
    return el;
  }

  function ratingLabel(average, count) {
    return count ? `${average.toLocaleString('es-AR')} · ${count === 1 ? '1 reseña' : `${count} reseñas`}` : 'Sin reseñas todavía';
  }

  function formatDate(sqliteUtc) {
    const date = new Date(`${sqliteUtc.replace(' ', 'T')}Z`);
    return date.toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' });
  }

  const CATEGORY_ORDER = ['desayunos', 'panaderia', 'entradas', 'principales', 'cenas', 'postres', 'bebidas'];

  function normalize(text) {
    return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  }

  function categoryRank(cat) {
    const i = CATEGORY_ORDER.indexOf(normalize(cat));
    return i === -1 ? CATEGORY_ORDER.length : i;
  }

  function sortCategories(categories) {
    return [...new Set(categories.filter(Boolean))].sort((a, b) => categoryRank(a) - categoryRank(b) || a.localeCompare(b, 'es'));
  }

  function categoryPicker(container, categories, selected = '', emptyLabel = 'Sin categoría') {
    const values = ['', ...sortCategories(categories)];
    const current = values.includes(selected) ? selected : '';
    const labelOf = (value) => value || emptyLabel;

    const details = document.createElement('details');
    details.className = 'cat-picker';
    const summary = document.createElement('summary');
    summary.textContent = labelOf(current);
    const panel = document.createElement('div');
    panel.className = 'cat-picker-options';

    for (const value of values) {
      const label = document.createElement('label');
      label.className = 'cat-link' + (value === current ? ' active' : '');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'category';
      input.value = value;
      input.checked = value === current;
      input.hidden = true;
      input.addEventListener('change', () => {
        summary.textContent = labelOf(value);
        for (const link of panel.querySelectorAll('.cat-link')) {
          link.classList.toggle('active', link.querySelector('input').checked);
        }
        details.open = false;
      });
      const text = document.createElement('span');
      text.textContent = labelOf(value);
      label.append(input, text);
      panel.append(label);
    }

    details.append(summary, panel);
    container.replaceChildren(details);
  }

  function selectedCategory(container) {
    return container.querySelector('input:checked')?.value ?? '';
  }

  return {
    logo, formatPrice, stars, ratingLabel, formatDate,
    normalize, sortCategories, categoryPicker, selectedCategory,
  };
})();
