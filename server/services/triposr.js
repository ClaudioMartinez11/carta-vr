const WORKER_TIMEOUT_MS = 15 * 60 * 1000;

async function callWorker(endpoint, imageBuffer, extra = {}) {
  const baseUrl = process.env.WORKER_URL;
  const res = await fetch(`${baseUrl.replace(/\/$/, '')}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image_base64: imageBuffer.toString('base64'), ...extra }),
    signal: AbortSignal.timeout(WORKER_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Worker de 3D respondió ${res.status}: ${await res.text()}`);
  return Buffer.from(await res.arrayBuffer());
}

const generateGlb = (texturePng) => callWorker('/generate', texturePng);
const generateReliefGlb = (texturePng) => callWorker('/relief', texturePng);
const generatePlateGlb = (photo, circle) => callWorker('/plate', photo, { circle });

module.exports = { generateGlb, generateReliefGlb, generatePlateGlb };
