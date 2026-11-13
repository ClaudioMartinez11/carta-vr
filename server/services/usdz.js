const fs = require('node:fs/promises');
const sharp = require('sharp');
const { createGltfIO } = require('./gltf-io');

const ZIP_ALIGNMENT = 64;
const MODEL_FILE = 'model.usda';
const NATIVE_IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg' };

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i];
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuffer = Buffer.from(name, 'utf8');
    const base = offset + 30 + nameBuffer.length;
    let padding = (ZIP_ALIGNMENT - (base % ZIP_ALIGNMENT)) % ZIP_ALIGNMENT;
    if (padding > 0 && padding < 4) padding += ZIP_ALIGNMENT;
    const extra = Buffer.alloc(padding);
    if (padding) {
      extra.writeUInt16LE(0x1986, 0);
      extra.writeUInt16LE(padding - 4, 2);
    }
    const crc = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBuffer.length, 26);
    header.writeUInt16LE(extra.length, 28);
    parts.push(header, nameBuffer, extra, data);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBuffer.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBuffer);
    offset += header.length + nameBuffer.length + extra.length + data.length;
  }
  const centralBuffer = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, centralBuffer, end]);
}

function num(value, digits = 6) {
  let text = value.toFixed(digits);
  text = text.replace(/0+$/, '').replace(/\.$/, '');
  return text === '-0' || text === '-' || text === '' ? '0' : text;
}

function vectorList(values, size, digits) {
  const rows = [];
  for (let i = 0; i < values.length; i += size) {
    rows.push(`(${Array.from(values.subarray(i, i + size), (v) => num(v, digits)).join(', ')})`);
  }
  return `[${rows.join(', ')}]`;
}

function transformPoint(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function transformDirection(m, x, y, z) {
  const v = [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];
  const length = Math.hypot(...v) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

function readPrimitive(prim, matrix) {
  const position = prim.getAttribute('POSITION');
  const normal = prim.getAttribute('NORMAL');
  const uv = prim.getAttribute('TEXCOORD_0');
  const count = position.getCount();
  const points = new Float32Array(count * 3);
  const normals = normal ? new Float32Array(count * 3) : null;
  const st = uv ? new Float32Array(count * 2) : null;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const tmp = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    position.getElement(i, tmp);
    const p = transformPoint(matrix, tmp[0], tmp[1], tmp[2]);
    points.set(p, i * 3);
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], p[k]);
      max[k] = Math.max(max[k], p[k]);
    }
    if (normals) {
      normal.getElement(i, tmp);
      normals.set(transformDirection(matrix, tmp[0], tmp[1], tmp[2]), i * 3);
    }
    if (st) {
      uv.getElement(i, tmp);
      st[i * 2] = tmp[0];
      st[i * 2 + 1] = 1 - tmp[1];
    }
  }
  const indexAccessor = prim.getIndices();
  const indices = indexAccessor ? indexAccessor.getArray() : Uint32Array.from({ length: count }, (_, i) => i);
  return { points, normals, st, indices, min, max };
}

async function textureFile(texture, files, cache, { dataTexture = false } = {}) {
  if (cache.has(texture)) return cache.get(texture);
  let data = Buffer.from(texture.getImage());
  let extension = NATIVE_IMAGE_TYPES[texture.getMimeType()];
  if (!extension) {
    if (dataTexture) {
      data = await sharp(data).png().toBuffer();
      extension = 'png';
    } else {
      data = await sharp(data).jpeg({ quality: 90 }).toBuffer();
      extension = 'jpg';
    }
  }
  const name = `textures/texture_${cache.size}.${extension}`;
  files.push({ name, data });
  cache.set(texture, name);
  return name;
}

function materialBlock(id, material, textures) {
  const [r, g, b] = material ? material.getBaseColorFactor() : [0.8, 0.8, 0.8, 1];
  const roughness = material ? material.getRoughnessFactor() : 0.7;
  const metallic = material ? material.getMetallicFactor() : 0;
  const [er, eg, eb] = material ? material.getEmissiveFactor() : [0, 0, 0];
  const normalScale = material && material.getNormalTexture() ? material.getNormalScale() : 1;
  const occlusionStrength = material && material.getOcclusionTexture() ? material.getOcclusionStrength() : 1;
  const path = `/Root/Materials/${id}`;
  const diffuse = textures.baseColor
    ? `color3f inputs:diffuseColor.connect = <${path}/baseColorTexture.outputs:rgb>`
    : `color3f inputs:diffuseColor = (${num(r)}, ${num(g)}, ${num(b)})`;
  const shaders = Object.entries({
    baseColorTexture: textures.baseColor && `
      def Shader "baseColorTexture"
      {
        uniform token info:id = "UsdUVTexture"
        asset inputs:file = @${textures.baseColor}@
        float2 inputs:st.connect = <${path}/stReader.outputs:result>
        float4 inputs:scale = (${num(r)}, ${num(g)}, ${num(b)}, 1)
        token inputs:sourceColorSpace = "sRGB"
        token inputs:wrapS = "repeat"
        token inputs:wrapT = "repeat"
        float3 outputs:rgb
      }
`,
    normalTexture: textures.normal && `
      def Shader "normalTexture"
      {
        uniform token info:id = "UsdUVTexture"
        asset inputs:file = @${textures.normal}@
        float2 inputs:st.connect = <${path}/stReader.outputs:result>
        float4 inputs:scale = (${num(2 * normalScale)}, ${num(2 * normalScale)}, 2, 1)
        float4 inputs:bias = (${num(-normalScale)}, ${num(-normalScale)}, -1, 0)
        token inputs:sourceColorSpace = "raw"
        token inputs:wrapS = "repeat"
        token inputs:wrapT = "repeat"
        float3 outputs:rgb
      }
`,
    metallicRoughnessTexture: textures.metallicRoughness && `
      def Shader "metallicRoughnessTexture"
      {
        uniform token info:id = "UsdUVTexture"
        asset inputs:file = @${textures.metallicRoughness}@
        float2 inputs:st.connect = <${path}/stReader.outputs:result>
        float4 inputs:scale = (1, ${num(roughness)}, ${num(metallic)}, 1)
        token inputs:sourceColorSpace = "raw"
        token inputs:wrapS = "repeat"
        token inputs:wrapT = "repeat"
        float outputs:g
        float outputs:b
      }
`,
    occlusionTexture: textures.occlusion && `
      def Shader "occlusionTexture"
      {
        uniform token info:id = "UsdUVTexture"
        asset inputs:file = @${textures.occlusion}@
        float2 inputs:st.connect = <${path}/stReader.outputs:result>
        float4 inputs:scale = (${num(occlusionStrength)}, 1, 1, 1)
        float4 inputs:bias = (${num(1 - occlusionStrength)}, 0, 0, 0)
        token inputs:sourceColorSpace = "raw"
        token inputs:wrapS = "repeat"
        token inputs:wrapT = "repeat"
        float outputs:r
      }
`,
    emissiveTexture: textures.emissive && `
      def Shader "emissiveTexture"
      {
        uniform token info:id = "UsdUVTexture"
        asset inputs:file = @${textures.emissive}@
        float2 inputs:st.connect = <${path}/stReader.outputs:result>
        float4 inputs:scale = (${num(er)}, ${num(eg)}, ${num(eb)}, 1)
        token inputs:sourceColorSpace = "sRGB"
        token inputs:wrapS = "repeat"
        token inputs:wrapT = "repeat"
        float3 outputs:rgb
      }
`,
  }).filter(([, shader]) => shader).map(([, shader]) => shader).join('');
  const uvReader = Object.values(textures).some(Boolean)
    ? `
      def Shader "stReader"
      {
        uniform token info:id = "UsdPrimvarReader_float2"
        string inputs:varname = "st"
        float2 outputs:result
      }
`
    : '';
  const surfaceInputs = [
    textures.normal
      ? `        normal3f inputs:normal.connect = <${path}/normalTexture.outputs:rgb>`
      : '',
    textures.metallicRoughness
      ? `        float inputs:metallic.connect = <${path}/metallicRoughnessTexture.outputs:b>\n        float inputs:roughness.connect = <${path}/metallicRoughnessTexture.outputs:g>`
      : `        float inputs:metallic = ${num(metallic)}\n        float inputs:roughness = ${num(roughness)}`,
    textures.occlusion
      ? `        float inputs:occlusion.connect = <${path}/occlusionTexture.outputs:r>`
      : '',
    textures.emissive
      ? `        color3f inputs:emissiveColor.connect = <${path}/emissiveTexture.outputs:rgb>`
      : `        color3f inputs:emissiveColor = (${num(er)}, ${num(eg)}, ${num(eb)})`,
  ].filter(Boolean).join('\n');

  return `    def Material "${id}"
    {
      token outputs:surface.connect = <${path}/surface.outputs:surface>

      def Shader "surface"
      {
        uniform token info:id = "UsdPreviewSurface"
        ${diffuse}
${surfaceInputs}
        float inputs:opacity = 1
        token outputs:surface
      }
${uvReader}${shaders}    }
`;
}

function meshBlock(name, data, materialId) {
  const faceCount = data.indices.length / 3;
  const extent = `[(${data.min.map((v) => num(v)).join(', ')}), (${data.max.map((v) => num(v)).join(', ')})]`;
  const lines = [
    `    def Mesh "${name}" (`,
    '      prepend apiSchemas = ["MaterialBindingAPI"]',
    '    )',
    '    {',
    `      rel material:binding = </Root/Materials/${materialId}>`,
    '      uniform bool doubleSided = true',
    '      uniform token subdivisionScheme = "none"',
    `      float3[] extent = ${extent}`,
    `      int[] faceVertexCounts = [${new Array(faceCount).fill(3).join(', ')}]`,
    `      int[] faceVertexIndices = [${Array.prototype.join.call(data.indices, ', ')}]`,
    `      point3f[] points = ${vectorList(data.points, 3, 5)}`,
  ];
  if (data.normals) {
    lines.push(`      normal3f[] normals = ${vectorList(data.normals, 3, 4)} (`, '        interpolation = "vertex"', '      )');
  }
  if (data.st) {
    lines.push(`      texCoord2f[] primvars:st = ${vectorList(data.st, 2, 5)} (`, '        interpolation = "vertex"', '      )');
  }
  lines.push('    }', '');
  return lines.join('\n');
}

async function glbToUsdz(glbBuffer) {
  const doc = await (await createGltfIO()).readBinary(new Uint8Array(glbBuffer));
  const files = [];
  const textureCache = new Map();
  const materialIds = new Map();
  const materials = [];
  const meshes = [];

  for (const scene of doc.getRoot().listScenes()) {
    const stack = [...scene.listChildren()];
    while (stack.length) {
      const node = stack.pop();
      stack.push(...node.listChildren());
      const mesh = node.getMesh();
      if (!mesh) continue;
      const matrix = node.getWorldMatrix();
      for (const prim of mesh.listPrimitives()) {
        if (prim.getMode() !== 4) continue;
        const material = prim.getMaterial();
        if (!materialIds.has(material)) {
          const id = `Material_${materialIds.size}`;
          materialIds.set(material, id);
          const textures = {};
          if (material) {
            const slots = {
              baseColor: material.getBaseColorTexture(),
              normal: material.getNormalTexture(),
              metallicRoughness: material.getMetallicRoughnessTexture(),
              occlusion: material.getOcclusionTexture(),
              emissive: material.getEmissiveTexture(),
            };
            for (const [slot, texture] of Object.entries(slots)) {
              if (!texture) continue;
              const dataTexture = slot === 'normal' || slot === 'metallicRoughness' || slot === 'occlusion';
              textures[slot] = await textureFile(texture, files, textureCache, { dataTexture });
            }
          }
          materials.push(materialBlock(id, material, textures));
        }
        meshes.push(meshBlock(`Mesh_${meshes.length}`, readPrimitive(prim, matrix), materialIds.get(material)));
      }
    }
  }
  if (!meshes.length) throw new Error('El modelo no tiene mallas de triángulos para convertir a USDZ');

  const usda = `#usda 1.0
(
    defaultPrim = "Root"
    metersPerUnit = 1
    upAxis = "Y"
)

def Xform "Root" (
    kind = "component"
)
{
${meshes.join('\n')}
    def Scope "Materials"
    {
${materials.join('\n')}    }
}
`;
  files.unshift({ name: MODEL_FILE, data: Buffer.from(usda, 'utf8') });
  return writeZip(files);
}

async function buildUsdz(glbPath, usdzPath) {
  await fs.writeFile(usdzPath, await glbToUsdz(await fs.readFile(glbPath)));
  return usdzPath;
}

module.exports = { buildUsdz, glbToUsdz };
