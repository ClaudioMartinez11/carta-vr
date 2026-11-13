const { weld, simplify, prune, textureCompress, dedup } = require('@gltf-transform/functions');
const { MeshoptSimplifier } = require('meshoptimizer');
const sharp = require('sharp');
const { createGltfIO } = require('./gltf-io');

const MAX_FACES = Number(process.env.MODEL_MAX_FACES) || 150000;
const TEXTURE_SIZE = Number(process.env.MODEL_TEXTURE_SIZE) || 2048;
const JPEG_QUALITY = 88;
const SIMPLIFY_ERROR = 0.01;

function countFaces(doc) {
  let faces = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const indices = prim.getIndices();
      faces += indices ? indices.getCount() / 3 : prim.getAttribute('POSITION').getCount() / 3;
    }
  }
  return faces;
}

async function optimizeGlb(glbBuffer, { maxFaces = MAX_FACES, textureSize = TEXTURE_SIZE } = {}) {
  await MeshoptSimplifier.ready;
  const io = await createGltfIO();
  const doc = await io.readBinary(new Uint8Array(glbBuffer));

  const faces = countFaces(doc);
  const steps = [dedup()];
  if (faces > maxFaces) {
    steps.push(weld(), simplify({ simplifier: MeshoptSimplifier, ratio: maxFaces / faces, error: SIMPLIFY_ERROR, lockBorder: false }));
  }
  steps.push(
    prune(),
    textureCompress({ encoder: sharp, targetFormat: 'jpeg', resize: [textureSize, textureSize], quality: JPEG_QUALITY })
  );
  await doc.transform(...steps);

  return Buffer.from(await io.writeBinary(doc));
}

module.exports = { optimizeGlb, MAX_FACES };
