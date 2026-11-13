const BASE_URL = 'https://api.meshy.ai/openapi/v1/image-to-3d';
const POLL_INTERVAL_MS = 5000;
const TIMEOUT_MS = 15 * 60 * 1000;

function authHeaders() {
  const key = process.env.MESHY_API_KEY;
  if (!key) throw new Error('Falta MESHY_API_KEY');
  return { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
}

async function createTask(imagePng) {
  const res = await fetch(BASE_URL, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      image_url: `data:image/png;base64,${imagePng.toString('base64')}`,
      should_texture: true,
      enable_pbr: true,
      target_formats: ['glb', 'usdz'],
    }),
  });
  if (!res.ok) throw new Error(`Meshy respondió ${res.status} al crear la tarea`);
  const { result } = await res.json();
  return result;
}

async function waitForTask(taskId) {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    const res = await fetch(`${BASE_URL}/${taskId}`, { headers: authHeaders() });
    if (!res.ok) throw new Error(`Meshy respondió ${res.status} al consultar la tarea`);
    const task = await res.json();
    if (task.status === 'SUCCEEDED') return task;
    if (task.status === 'FAILED' || task.status === 'CANCELED') {
      throw new Error(`Tarea de Meshy ${task.status.toLowerCase()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error('Tiempo de espera agotado en Meshy');
}

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`No se pudo descargar el modelo (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

async function generateModel(imagePng) {
  const taskId = await createTask(imagePng);
  const task = await waitForTask(taskId);
  const glb = await download(task.model_urls.glb);
  const usdz = task.model_urls.usdz ? await download(task.model_urls.usdz) : null;
  return { glb, usdz };
}

module.exports = { generateModel };
