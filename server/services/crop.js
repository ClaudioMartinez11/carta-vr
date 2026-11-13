const sharp = require('sharp');

const OUTPUT_SIZE = 1024;

async function cropToPlate(inputBuffer, circle) {
  const { cx, cy, r } = circle;
  const meta = await sharp(inputBuffer).metadata();
  const left = Math.max(0, Math.round(cx - r));
  const top = Math.max(0, Math.round(cy - r));
  const side = Math.min(Math.round(2 * r), meta.width - left, meta.height - top);

  const square = await sharp(inputBuffer)
    .extract({ left, top, width: side, height: side })
    .resize(OUTPUT_SIZE, OUTPUT_SIZE)
    .ensureAlpha()
    .png()
    .toBuffer();

  const c = OUTPUT_SIZE / 2;
  const mask = Buffer.from(
    `<svg width="${OUTPUT_SIZE}" height="${OUTPUT_SIZE}"><circle cx="${c}" cy="${c}" r="${c}" fill="white"/></svg>`
  );

  const png = await sharp(square)
    .composite([{ input: mask, blend: 'dest-in' }])
    .png()
    .toBuffer();

  return { png, size: OUTPUT_SIZE };
}

module.exports = { cropToPlate, OUTPUT_SIZE };
