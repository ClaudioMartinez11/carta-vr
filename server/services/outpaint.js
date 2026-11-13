const sharp = require('sharp');

async function mockOutpaint(platePng) {
  const flat = await sharp(platePng).flatten({ background: '#c9a46a' }).png().toBuffer();
  const blurred = await sharp(flat).blur(40).png().toBuffer();
  const { data, info } = await sharp(blurred)
    .composite([{ input: platePng }])
    .png()
    .toBuffer({ resolveWithObject: true });
  return { png: data, width: info.width, height: info.height };
}

async function providerOutpaint(platePng) {
  const { OUTPAINT_API_URL, OUTPAINT_API_KEY } = process.env;
  if (!OUTPAINT_API_URL || !OUTPAINT_API_KEY) {
    throw new Error('Falta OUTPAINT_API_URL u OUTPAINT_API_KEY para el proveedor de IA');
  }
  const res = await fetch(OUTPAINT_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${OUTPAINT_API_KEY}`,
      'Content-Type': 'image/png',
    },
    body: platePng,
  });
  if (!res.ok) {
    throw new Error(`Proveedor de IA respondió ${res.status}`);
  }
  const png = Buffer.from(await res.arrayBuffer());
  return { png };
}

function getOutpaintProvider() {
  return process.env.OUTPAINT_PROVIDER === 'real' ? providerOutpaint : mockOutpaint;
}

module.exports = { getOutpaintProvider, mockOutpaint, providerOutpaint };
