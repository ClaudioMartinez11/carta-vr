function parseCircle(raw) {
  const c = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const { cx, cy, r } = c || {};
  if (![cx, cy, r].every((v) => Number.isFinite(v)) || r <= 0) {
    throw new Error('Círculo inválido');
  }
  return { cx, cy, r };
}

module.exports = { parseCircle };
