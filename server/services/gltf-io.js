const { NodeIO } = require('@gltf-transform/core');
const { ALL_EXTENSIONS } = require('@gltf-transform/extensions');
const draco3d = require('draco3dgltf');
const { MeshoptDecoder } = require('meshoptimizer');

let dracoDecoderPromise;

async function createGltfIO() {
  await MeshoptDecoder.ready;
  if (!dracoDecoderPromise) dracoDecoderPromise = draco3d.createDecoderModule();
  const dracoDecoder = await dracoDecoderPromise;
  return new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'draco3d.decoder': dracoDecoder,
      'meshopt.decoder': MeshoptDecoder,
    });
}

module.exports = { createGltfIO };
