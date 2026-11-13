const sharp = require('sharp');

const BASE_URL = (process.env.TRIPO_BASE_URL || 'https://openapi.tripo3d.ai').replace(/\/$/, '');
const MODEL_VERSION = process.env.TRIPO_MODEL || 'v3.1-20260211';
const POLL_INTERVAL_MS = 4000;
const TIMEOUT_MS = 10 * 60 * 1000;
const PADDING = 0.12;
const INPUT_SIZE = 1536;
const FAILED_STATUSES = new Set(['failed', 'cancelled', 'banned', 'expired', 'unknown']);

async function api(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: { Authorization: `Bearer ${process.env.TRIPO_API_KEY}`, ...(options.headers || {}) },
    signal: AbortSignal.timeout(60000),
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`Tripo respondió ${res.status}: ${text.slice(0, 300)}`);
  }
  if (!res.ok || (body.code != null && body.code !== 0)) {
    throw new Error(`Tripo respondió ${res.status}: ${text.slice(0, 300)}`);
  }
  return 'data' in body ? body.data : body;
}

async function cropAroundPlate(photoBuffer, circle) {
  const oriented = await sharp(photoBuffer).rotate().toBuffer();
  const meta = await sharp(oriented).metadata();
  const reach = circle.r * (1 + PADDING);
  const left = Math.max(0, Math.round(circle.cx - reach));
  const top = Math.max(0, Math.round(circle.cy - reach));
  const width = Math.min(Math.round(2 * reach), meta.width - left);
  const height = Math.min(Math.round(2 * reach), meta.height - top);
  return sharp(oriented)
    .extract({ left, top, width, height })
    .resize(INPUT_SIZE, INPUT_SIZE, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 95 })
    .toBuffer();
}

async function uploadImage(jpeg) {
  const form = new FormData();
  form.append('file', new Blob([jpeg], { type: 'image/jpeg' }), 'plato.jpg');
  const data = await api('/v3/files', { method: 'POST', body: form });
  if (!data.file_token) throw new Error('Tripo no devolvió file_token');
  return data.file_token;
}

async function waitForTask(taskId) {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    const task = await api(`/v3/tasks/${taskId}`);
    const status = String(task.status || '').toLowerCase();
    if (status === 'success') return task;
    if (FAILED_STATUSES.has(status)) throw new Error(`Tripo terminó con estado ${status}: ${task.error_msg || ''}`);
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error('Tripo tardó demasiado en generar el modelo');
}

async function generateTripoGlb(photoBuffer, circle) {
  const fileToken = await cropAroundPlate(photoBuffer, circle).then(uploadImage);
  const payload = {
    input: fileToken,
    model: MODEL_VERSION,
    texture: true,
    pbr: true,
    texture_quality: process.env.TRIPO_TEXTURE_QUALITY || 'detailed',
    geometry_quality: process.env.TRIPO_GEOMETRY_QUALITY || 'detailed',
    texture_alignment: 'original_image',
    orientation: 'default',
    export_uv: true,
  };
  if (process.env.TRIPO_FACE_LIMIT) payload.face_limit = Number(process.env.TRIPO_FACE_LIMIT);

  const created = await api('/v3/generation/image-to-model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const task = await waitForTask(created.task_id);

  const output = task.output || {};
  const url = output.model_url || output.pbr_model_url || output.model || output.pbr_model;
  if (!url) throw new Error('Tripo no devolvió la URL del modelo');
  const res = await fetch(url, { signal: AbortSignal.timeout(5 * 60 * 1000) });
  if (!res.ok) throw new Error(`No se pudo descargar el modelo de Tripo (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

module.exports = { generateTripoGlb };
