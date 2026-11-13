const sharp = require('sharp');
const { Document } = require('@gltf-transform/core');
const { getBounds } = require('@gltf-transform/functions');
const { createGltfIO } = require('./gltf-io');

const SEGMENTS = 96;
const FOOD_HEIGHT_RATIO = 0.2;
const PLATE_THICKNESS_RATIO = 0.04;

function buildTopGeometry(radius, segments) {
  const positions = [];
  const uvs = [];
  const indices = [];
  const height = (r) => FOOD_HEIGHT_RATIO * radius * Math.sqrt(Math.max(0, 1 - (r / radius) ** 2)) + PLATE_THICKNESS_RATIO * radius;

  positions.push(0, height(0), 0);
  uvs.push(0.5, 0.5);
  for (let ring = 1; ring <= segments; ring++) {
    const r = (ring / segments) * radius;
    for (let s = 0; s < segments; s++) {
      const theta = (s / segments) * Math.PI * 2;
      const x = r * Math.cos(theta);
      const z = r * Math.sin(theta);
      positions.push(x, height(r), z);
      uvs.push(0.5 + x / (2 * radius), 0.5 + z / (2 * radius));
    }
  }
  for (let s = 0; s < segments; s++) {
    indices.push(0, 1 + ((s + 1) % segments), 1 + s);
  }
  for (let ring = 1; ring < segments; ring++) {
    const base = 1 + (ring - 1) * segments;
    const next = 1 + ring * segments;
    for (let s = 0; s < segments; s++) {
      const a = base + s;
      const b = base + ((s + 1) % segments);
      const c = next + s;
      const d = next + ((s + 1) % segments);
      indices.push(a, b, c, b, d, c);
    }
  }
  return { positions, uvs, indices };
}

function buildSolidGeometry(radius, segments) {
  const positions = [];
  const indices = [];
  const top = PLATE_THICKNESS_RATIO * radius;

  for (let s = 0; s <= segments; s++) {
    const theta = (s / segments) * Math.PI * 2;
    const x = radius * Math.cos(theta);
    const z = radius * Math.sin(theta);
    positions.push(x, top, z, x, 0, z);
  }
  for (let s = 0; s < segments; s++) {
    const a = s * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, b, c, b, d, c);
  }

  const centerTop = positions.length / 3;
  positions.push(0, top, 0);
  const centerBottom = positions.length / 3;
  positions.push(0, 0, 0);
  for (let s = 0; s < segments; s++) {
    const a = s * 2;
    const next = (s + 1) * 2;
    indices.push(centerTop, a, next);
    indices.push(centerBottom, next + 1, a + 1);
  }
  return { positions, indices };
}

async function edgeColor(texturePng) {
  const { channels } = await sharp(texturePng).stats();
  return [channels[0].mean / 255, channels[1].mean / 255, channels[2].mean / 255, 1];
}

function computeNormals(positions, indices) {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
    const ux = positions[b] - positions[a];
    const uy = positions[b + 1] - positions[a + 1];
    const uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a];
    const vy = positions[c + 1] - positions[a + 1];
    const vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) {
      normals[v] += nx;
      normals[v + 1] += ny;
      normals[v + 2] += nz;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= len;
    normals[i + 1] /= len;
    normals[i + 2] /= len;
  }
  return normals;
}

async function buildDishGlb({ texturePng, diameterCm }) {
  const radius = diameterCm / 200;
  const top = buildTopGeometry(radius, SEGMENTS);
  const solid = buildSolidGeometry(radius, SEGMENTS);
  const sideColor = await edgeColor(texturePng);

  const doc = new Document();
  const buffer = doc.createBuffer();

  const texture = doc.createTexture('dish-texture').setMimeType('image/png').setImage(texturePng);
  const topMaterial = doc
    .createMaterial('dish-top')
    .setBaseColorTexture(texture)
    .setMetallicFactor(0)
    .setRoughnessFactor(0.55)
    .setDoubleSided(true);
  const solidMaterial = doc
    .createMaterial('dish-solid')
    .setBaseColorFactor(sideColor)
    .setMetallicFactor(0)
    .setRoughnessFactor(0.7)
    .setDoubleSided(true);

  const vec3 = (arr) => doc.createAccessor().setType('VEC3').setArray(new Float32Array(arr)).setBuffer(buffer);
  const indexAccessor = (arr) => doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(arr)).setBuffer(buffer);

  const topPrimitive = doc
    .createPrimitive()
    .setAttribute('POSITION', vec3(top.positions))
    .setAttribute('NORMAL', vec3(computeNormals(top.positions, top.indices)))
    .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(top.uvs)).setBuffer(buffer))
    .setIndices(indexAccessor(top.indices))
    .setMaterial(topMaterial);

  const solidPrimitive = doc
    .createPrimitive()
    .setAttribute('POSITION', vec3(solid.positions))
    .setAttribute('NORMAL', vec3(computeNormals(solid.positions, solid.indices)))
    .setIndices(indexAccessor(solid.indices))
    .setMaterial(solidMaterial);

  const mesh = doc.createMesh('dish').addPrimitive(topPrimitive).addPrimitive(solidPrimitive);
  const node = doc.createNode('dish').setMesh(mesh);
  doc.createScene('scene').addChild(node);

  return Buffer.from(await (await createGltfIO()).writeBinary(doc));
}

async function fitGlbToDiameter(glbBuffer, diameterCm, heightCm = null) {
  const io = await createGltfIO();
  const doc = await io.readBinary(new Uint8Array(glbBuffer));
  const root = doc.getRoot();

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const scene of root.listScenes()) {
    const bounds = getBounds(scene);
    if (!bounds.min.every(Number.isFinite) || !bounds.max.every(Number.isFinite)) continue;
    minX = Math.min(minX, bounds.min[0]);
    minY = Math.min(minY, bounds.min[1]);
    minZ = Math.min(minZ, bounds.min[2]);
    maxX = Math.max(maxX, bounds.max[0]);
    maxY = Math.max(maxY, bounds.max[1]);
    maxZ = Math.max(maxZ, bounds.max[2]);
  }

  if (![minX, minY, minZ, maxX, maxY, maxZ].every(Number.isFinite)) {
    throw new Error('El modelo no tiene geometría con límites válidos');
  }
  const diameter = Math.max(maxX - minX, maxZ - minZ);
  if (!(diameter > 0) || !(diameterCm > 0)) throw new Error('El diámetro del modelo y del plato debe ser mayor que cero');

  let scale = diameterCm / 100 / diameter;
  const height = maxY - minY;
  if (heightCm > 0 && height > 0) {
    scale = Math.min(scale, heightCm / 100 / height);
  }
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;

  const fit = doc.createNode('fit')
    .setScale([scale, scale, scale])
    .setTranslation([-cx * scale, -minY * scale, -cz * scale]);
  for (const scene of root.listScenes()) {
    for (const child of scene.listChildren()) {
      scene.removeChild(child);
      fit.addChild(child);
    }
    scene.addChild(fit);
  }

  return Buffer.from(await io.writeBinary(doc));
}

module.exports = { buildDishGlb, fitGlbToDiameter };
