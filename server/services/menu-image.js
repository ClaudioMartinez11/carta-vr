const sharp = require('sharp');

const MAX_DIMENSION = 640;

function createMenuImage(inputBuffer) {
  const encode = (quality) => sharp(inputBuffer)
    .rotate()
    .resize({ width: MAX_DIMENSION, height: MAX_DIMENSION, fit: 'inside', withoutEnlargement: true })
    .webp({ quality, effort: 4 })
    .toBuffer();

  return encode(78).then((image) => (
    image.length < inputBuffer.length ? image : encode(68)
  ));
}

module.exports = { createMenuImage };
