function setupCrop(root) {
  const $ = (sel) => root.querySelector(sel);
  const img = $('[data-crop="image"]');
  const preview = $('[data-crop="preview"]');
  const guide = $('[data-crop="guide"]');
  const fields = $('[data-crop="fields"]');
  const slider = (name) => $(`input[name="${name}"]`);

  function naturalCircle() {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const min = Math.min(w, h);
    return {
      cx: (Number(slider('cx').value) / 100) * w,
      cy: (Number(slider('cy').value) / 100) * h,
      r: (Number(slider('r').value) / 100) * min,
    };
  }

  function drawGuide() {
    const scale = img.clientWidth / img.naturalWidth;
    const { cx, cy, r } = naturalCircle();
    guide.style.width = `${2 * r * scale}px`;
    guide.style.height = `${2 * r * scale}px`;
    guide.style.left = `${(cx - r) * scale}px`;
    guide.style.top = `${(cy - r) * scale}px`;
  }

  $('input[type="file"]').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    img.src = URL.createObjectURL(file);
    img.onload = () => {
      preview.hidden = false;
      fields.hidden = false;
      drawGuide();
    };
  });

  ['cx', 'cy', 'r'].forEach((name) => slider(name).addEventListener('input', drawGuide));
  window.addEventListener('resize', () => { if (!preview.hidden) drawGuide(); });

  return {
    circle: () => JSON.stringify(naturalCircle()),
    reset() {
      preview.hidden = true;
      fields.hidden = true;
      img.removeAttribute('src');
    },
  };
}
