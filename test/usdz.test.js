const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { buildDishGlb } = require('../server/services/glb');
const { glbToUsdz } = require('../server/services/usdz');
const { createGltfIO } = require('../server/services/gltf-io');

function unzipStoredEntries(zip) {
  const entries = new Map();
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const size = zip.readUInt32LE(offset + 18);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const name = zip.toString('utf8', nameStart, nameStart + nameLength);
    entries.set(name, zip.subarray(dataStart, dataStart + size));
    offset = dataStart + size;
  }
  return entries;
}

test('glbToUsdz incluye el mapa normal en el shader y como textura USDZ', async () => {
  const colorPng = await sharp({
    create: { width: 4, height: 4, channels: 3, background: '#c9a46a' },
  }).png().toBuffer();
  const normalPng = await sharp(
    Buffer.from([128, 128, 255, 128, 128, 255, 128, 128, 255, 128, 128, 255]),
    { raw: { width: 2, height: 2, channels: 3 } },
  ).png().toBuffer();
  const glb = await buildDishGlb({ texturePng: colorPng, diameterCm: 26 });
  const io = await createGltfIO();
  const doc = await io.readBinary(new Uint8Array(glb));
  const material = doc.getRoot().listMeshes()[0].listPrimitives()[0].getMaterial();
  material.setNormalTexture(doc.createTexture('normal-map').setMimeType('image/png').setImage(normalPng));
  material.setNormalScale(0.65);
  const withNormalMap = Buffer.from(await io.writeBinary(doc));

  const entries = unzipStoredEntries(await glbToUsdz(withNormalMap));
  const usda = entries.get('model.usda').toString('utf8');

  assert.match(usda, /uniform token info:id = "UsdPreviewSurface"/);
  assert.match(usda, /normal3f inputs:normal\.connect = <\/Root\/Materials\/Material_0\/normalTexture\.outputs:rgb>/);
  assert.match(usda, /token inputs:sourceColorSpace = "raw"/);
  assert.ok([...entries.values()].some((image) => image.equals(normalPng)), 'USDZ contiene los bytes del mapa normal');
});
