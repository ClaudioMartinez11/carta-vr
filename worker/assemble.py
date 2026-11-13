import moderngl
import numpy as np
import trimesh
from PIL import Image
from scipy import ndimage, sparse
from skimage.color import hsv2rgb, rgb2hsv

from relief import PLATE_TOP, SEGMENTS, TEXTURE_RADIUS, plate_body, plate_height

ITEM_WIDTH = 0.78
ITEM_FLATTEN = 0.6
SMOOTH_ITERATIONS = 14
SEEN_NORMAL_Y = 0.35
SATURATION_MIN = 0.25
DIFFUSION_STEPS = 400
DOUGH_COLOR = np.array([0.93, 0.72, 0.38])
SATURATION_BOOST = 1.22
BRIGHTNESS_GAMMA = 0.9
ROUGHNESS = 0.3
DILATE_PX = 16

PLACEMENTS = [
    (-0.38, 0.22, 20.0, 0.0),
    (0.38, 0.22, -25.0, 0.0),
    (0.0, -0.30, 5.0, 0.13),
]

UV_VERTEX = """
#version 330
in vec2 uv;
in vec3 color;
in float seen;
out vec3 v_color;
out float v_seen;
void main() {
    v_color = color;
    v_seen = seen;
    gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}
"""

UV_FRAGMENT = """
#version 330
in vec3 v_color;
in float v_seen;
out vec4 out_color;
void main() {
    out_color = vec4(v_color, v_seen);
}
"""


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def weld(mesh):
    keys = np.round(mesh.vertices / 1e-5).astype(np.int64)
    _, inverse = np.unique(keys, axis=0, return_inverse=True)
    inverse = inverse.reshape(-1)
    count = inverse.max() + 1
    counts = np.bincount(inverse, minlength=count)
    positions = np.stack(
        [np.bincount(inverse, weights=mesh.vertices[:, k], minlength=count) / counts for k in range(3)], -1
    )
    return inverse, trimesh.Trimesh(positions, inverse[mesh.faces], process=False)


def diffuse_colors(welded, colors, known):
    edges = welded.edges_unique
    n = len(welded.vertices)
    adjacency = sparse.coo_matrix((np.ones(len(edges)), (edges[:, 0], edges[:, 1])), shape=(n, n))
    adjacency = (adjacency + adjacency.T).tocsr()
    degree = np.maximum(np.asarray(adjacency.sum(axis=1)).ravel(), 1)[:, None]
    result = colors.copy()
    result[~known] = colors[known].mean(axis=0)
    for _ in range(DIFFUSION_STEPS):
        average = (adjacency @ result) / degree
        result[~known] = average[~known]
    return result


def enhance(rgb):
    hsv = rgb2hsv(np.clip(rgb, 0, 1))
    hsv[..., 1] = np.clip(hsv[..., 1] * SATURATION_BOOST, 0, 1)
    hsv[..., 2] = np.clip(hsv[..., 2] ** BRIGHTNESS_GAMMA * 1.04, 0, 1)
    return hsv2rgb(hsv)


def recolor(mesh, inverse, welded):
    material = mesh.visual.material
    texture = np.array(material.baseColorTexture.convert("RGB"))
    size = texture.shape[0]
    uv = np.asarray(mesh.visual.uv)

    cols = np.clip(np.round(uv[:, 0] * (size - 1)).astype(int), 0, size - 1)
    rows = np.clip(np.round((1 - uv[:, 1]) * (size - 1)).astype(int), 0, size - 1)
    sampled = texture[rows, cols] / 255.0

    count = len(welded.vertices)
    counts = np.bincount(inverse, minlength=count)
    welded_colors = np.stack(
        [np.bincount(inverse, weights=sampled[:, k], minlength=count) / counts for k in range(3)], -1
    )

    normal_y = np.asarray(welded.vertex_normals)[:, 1]
    safe = np.nan_to_num(np.asarray(welded.vertex_normals), nan=0.0)
    safe[np.linalg.norm(safe, axis=1) < 1e-6] = [0.0, 1.0, 0.0]
    split_normals = safe[inverse]
    normal_y = safe[:, 1]
    saturation = rgb2hsv(np.clip(welded_colors, 0, 1)[None])[0, :, 1]
    known = (normal_y > SEEN_NORMAL_Y) & (saturation > SATURATION_MIN)
    colors = diffuse_colors(welded, welded_colors, known)
    underside = smoothstep(0.2, -0.6, normal_y)[:, None]
    dough = DOUGH_COLOR * (1 - 0.18 * (1 - underside))
    blend = 0.6 + 0.3 * underside
    colors = np.where(known[:, None], colors, colors * (1 - blend) + dough * blend)
    seen_weight = smoothstep(0.15, 0.45, normal_y) * smoothstep(SATURATION_MIN - 0.08, SATURATION_MIN + 0.08, saturation)

    mesh.vertex_normals = split_normals
    material.baseColorFactor = [255, 255, 255, 255]

    data = np.hstack([uv, colors[inverse], seen_weight[inverse][:, None]]).astype("f4")
    ctx = moderngl.create_context(standalone=True)
    program = ctx.program(vertex_shader=UV_VERTEX, fragment_shader=UV_FRAGMENT)
    target = ctx.texture((size, size), 4, dtype="f4")
    framebuffer = ctx.framebuffer([target])
    framebuffer.use()
    ctx.viewport = (0, 0, size, size)
    ctx.disable(moderngl.DEPTH_TEST | moderngl.CULL_FACE)
    framebuffer.clear(0.0, 0.0, 0.0, -1.0)
    vbo = ctx.buffer(data.tobytes())
    ibo = ctx.buffer(mesh.faces.astype("i4").tobytes())
    ctx.vertex_array(program, [(vbo, "2f 3f 1f", "uv", "color", "seen")], ibo).render()
    raster = np.frombuffer(framebuffer.read(components=4, dtype="f4"), dtype="f4").reshape(size, size, 4)
    ctx.release()

    covered = raster[..., 3] >= 0
    weight = np.clip(raster[..., 3], 0, 1)[..., None]
    baked = np.flipud(texture) / 255.0
    out = np.where(covered[..., None], weight * baked + (1 - weight) * raster[..., :3], 0.0)

    if DILATE_PX:
        distance, (near_r, near_c) = ndimage.distance_transform_edt(~covered, return_indices=True)
        fill = (distance <= DILATE_PX) & ~covered
        out[fill] = out[near_r[fill], near_c[fill]]
    out = np.flipud(enhance(out))

    image = Image.fromarray((np.clip(out, 0, 1) * 255).astype(np.uint8))
    image.format = "JPEG"
    material.baseColorTexture = image
    material.roughnessFactor = ROUGHNESS
    material.metallicFactor = 0.0


def prepare_item(mesh: trimesh.Trimesh) -> trimesh.Trimesh:
    item = mesh.copy()
    inverse, welded = weld(item)
    trimesh.smoothing.filter_taubin(welded, lamb=0.5, nu=-0.53, iterations=SMOOTH_ITERATIONS)
    item.vertices = welded.vertices[inverse]
    recolor(item, inverse, welded)
    lo, hi = item.bounds
    item.apply_translation([-(lo[0] + hi[0]) / 2, -lo[1], -(lo[2] + hi[2]) / 2])
    scale = ITEM_WIDTH / max(hi[0] - lo[0], hi[2] - lo[2])
    item.apply_scale([scale, scale * ITEM_FLATTEN, scale])
    return item


def plain_plate_top(color):
    radii = np.linspace(0, TEXTURE_RADIUS, 40)
    theta = np.arange(SEGMENTS) / SEGMENTS * 2 * np.pi
    vertices = [[0, plate_height(0.0), 0]]
    for r in radii[1:]:
        vertices += np.stack([r * np.cos(theta), np.full(SEGMENTS, plate_height(r)), r * np.sin(theta)], -1).tolist()
    faces = [[0, 1 + (s + 1) % SEGMENTS, 1 + s] for s in range(SEGMENTS)]
    s = np.arange(SEGMENTS)
    for k in range(len(radii) - 2):
        a = 1 + k * SEGMENTS + s
        b = 1 + k * SEGMENTS + (s + 1) % SEGMENTS
        c = a + SEGMENTS
        d = b + SEGMENTS
        faces += np.stack([a, b, c], -1).tolist() + np.stack([b, d, c], -1).tolist()
    material = trimesh.visual.material.PBRMaterial(
        baseColorFactor=color, metallicFactor=0.0, roughnessFactor=0.35, doubleSided=True
    )
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    mesh.visual = trimesh.visual.TextureVisuals(material=material)
    return mesh


def build_plated_glb(item_mesh: trimesh.Trimesh) -> bytes:
    item = prepare_item(item_mesh)
    color = [242, 243, 244, 255]
    rim = float(plate_height(TEXTURE_RADIUS))
    scene = trimesh.Scene()
    scene.add_geometry(plain_plate_top(color), node_name="plato_superficie", geom_name="plato_superficie")
    scene.add_geometry(plate_body(rim, [c / 255 for c in color]), node_name="plato", geom_name="plato")

    for index, (x, z, yaw, lift) in enumerate(PLACEMENTS):
        pose = trimesh.transformations.rotation_matrix(np.radians(yaw), [0, 1, 0])
        pose[:3, 3] = [x, PLATE_TOP * 0.72 - 0.004 + lift, z]
        scene.add_geometry(item, node_name=f"medialuna_{index + 1}", geom_name="medialuna", transform=pose)
    return scene.export(file_type="glb")
