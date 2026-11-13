import sys
import time

import fast_simplification
import moderngl
import numpy as np
import trimesh
import xatlas
from PIL import Image
from scipy import ndimage
from scipy.spatial import cKDTree

TARGET_FACES = int(sys.argv[3]) if len(sys.argv) > 3 else 150000
MIN_COMPONENT_FACES = 300
ATLAS_SIDE = 2048
NEIGHBORS = 3
PADDING_PX = 6


def log(message, start=[time.time()]):
    print(f"[{time.time() - start[0]:6.1f}s] {message}", flush=True)


def sample_colors(texture, uv):
    h, w = texture.shape[:2]
    cols = np.clip(uv[:, 0] * (w - 1), 0, w - 1)
    rows = np.clip((1 - uv[:, 1]) * (h - 1), 0, h - 1)
    channels = [ndimage.map_coordinates(texture[..., c].astype(np.float32), [rows, cols], order=1) for c in range(3)]
    return np.stack(channels, -1)


def drop_debris(mesh):
    components = trimesh.graph.connected_components(mesh.face_adjacency, nodes=np.arange(len(mesh.faces)), min_len=MIN_COMPONENT_FACES)
    keep = np.concatenate(components)
    return mesh.submesh([keep], append=True)


def rasterize_positions(vertices, uvs, faces):
    ctx = moderngl.create_standalone_context()
    program = ctx.program(
        vertex_shader="""
        #version 330
        in vec2 in_uv; in vec3 in_pos; out vec3 v_pos;
        void main() { v_pos = in_pos; gl_Position = vec4(in_uv * 2.0 - 1.0, 0.0, 1.0); }
        """,
        fragment_shader="""
        #version 330
        in vec3 v_pos; out vec4 color;
        void main() { color = vec4(v_pos, 1.0); }
        """,
    )
    data = np.concatenate([uvs, vertices], axis=1).astype("f4")
    vbo = ctx.buffer(data.tobytes())
    ibo = ctx.buffer(faces.astype("i4").tobytes())
    vao = ctx.vertex_array(program, [(vbo, "2f 3f", "in_uv", "in_pos")], ibo)
    fbo = ctx.framebuffer(ctx.texture((ATLAS_SIDE, ATLAS_SIDE), 4, dtype="f4"))
    fbo.use()
    fbo.clear(0, 0, 0, 0)
    ctx.disable(moderngl.CULL_FACE | moderngl.DEPTH_TEST)
    vao.render()
    image = np.frombuffer(fbo.read(components=4, dtype="f4"), dtype="f4").reshape(ATLAS_SIDE, ATLAS_SIDE, 4)
    ctx.release()
    return image[..., :3], image[..., 3] > 0.5


def main(src, dst):
    scene = trimesh.load(src)
    geometry = next(iter(scene.geometry.values()))
    texture = np.array(geometry.visual.material.baseColorTexture.convert("RGB"))
    log(f"loaded {len(geometry.vertices)} verts {len(geometry.faces)} faces, texture {texture.shape}")

    colors = sample_colors(texture, geometry.visual.uv)
    original_points = np.asarray(geometry.vertices, dtype=np.float64)
    welded = trimesh.Trimesh(vertices=original_points, faces=geometry.faces, process=False)
    welded.merge_vertices()
    welded = drop_debris(welded)
    log(f"welded + debris removed: {len(welded.vertices)} verts {len(welded.faces)} faces")

    points, faces = fast_simplification.simplify(
        np.asarray(welded.vertices, dtype=np.float32), np.asarray(welded.faces, dtype=np.int32), target_count=TARGET_FACES, agg=5
    )
    simple = trimesh.Trimesh(vertices=points, faces=faces, process=True)
    simple.remove_unreferenced_vertices()
    log(f"decimated: {len(simple.vertices)} verts {len(simple.faces)} faces")

    vmapping, indices, uvs = xatlas.parametrize(np.asarray(simple.vertices, dtype=np.float32), np.asarray(simple.faces, dtype=np.uint32))
    if uvs.max() > 1.5:
        uvs = uvs / ATLAS_SIDE
    unwrapped = np.asarray(simple.vertices)[vmapping]
    log(f"unwrapped: {len(unwrapped)} verts, uv range {uvs.min():.3f}..{uvs.max():.3f}")

    positions, covered = rasterize_positions(unwrapped, uvs, indices)
    tree = cKDTree(original_points)
    atlas = np.zeros((ATLAS_SIDE, ATLAS_SIDE, 3), dtype=np.float32)
    texel_points = positions[covered]
    distances, neighbors = tree.query(texel_points, k=NEIGHBORS)
    weights = 1.0 / np.maximum(distances, 1e-9)
    weights /= weights.sum(axis=1, keepdims=True)
    atlas[covered] = (colors[neighbors] * weights[..., None]).sum(axis=1)
    log(f"baked {covered.sum()} texels")

    _, nearest = ndimage.distance_transform_edt(~covered, return_indices=True)
    padded = atlas[nearest[0], nearest[1]]
    near_edge = ndimage.distance_transform_edt(~covered) <= PADDING_PX
    atlas = np.where(covered[..., None] | ~near_edge[..., None], atlas, padded)
    atlas = np.where(covered[..., None], atlas, np.where(near_edge[..., None], padded, 40.0))
    image = Image.fromarray(np.flipud(np.clip(atlas, 0, 255).astype(np.uint8)))

    material = trimesh.visual.material.PBRMaterial(baseColorTexture=image, metallicFactor=0.0, roughnessFactor=0.7, doubleSided=False)
    result = trimesh.Trimesh(vertices=unwrapped, faces=indices, process=False)
    result.visual = trimesh.visual.TextureVisuals(uv=uvs, material=material)
    result.export(dst, file_type="glb")
    log(f"exported {dst}")


main(sys.argv[1], sys.argv[2])
