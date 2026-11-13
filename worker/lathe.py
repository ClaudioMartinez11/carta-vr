import numpy as np
import trimesh
from PIL import Image
from scipy import ndimage

SEGMENTS = 128
PROFILE_ROWS = 96
WALL = 0.0035
BASE = 0.011
RIM_ROUND_HEIGHT = 0.18


def silhouette_profile(cutout: Image.Image, height_m: float):
    alpha = np.array(cutout.convert("RGBA"))[..., 3] > 127
    alpha = ndimage.binary_closing(alpha, iterations=6)
    alpha = ndimage.binary_fill_holes(alpha)
    components, count = ndimage.label(alpha)
    sizes = np.bincount(components.ravel())
    sizes[0] = 0
    alpha = components == sizes.argmax()

    rows = np.where(alpha.any(axis=1))[0]
    top, bottom = rows.min(), rows.max()
    scale = height_m / (bottom - top)

    ys = np.linspace(bottom, top, PROFILE_ROWS)
    radii = []
    for y in ys:
        cols = np.where(alpha[int(round(y))])[0]
        radii.append((cols.max() - cols.min()) / 2 * scale)
    radii = ndimage.gaussian_filter1d(ndimage.median_filter(np.array(radii), 5, mode="nearest"), 1.5, mode="nearest")
    heights = np.linspace(0, height_m, PROFILE_ROWS)
    return heights, radii


def facet_factor(theta, sides, blend):
    sector = 2 * np.pi / sides
    local = (theta % sector) - sector / 2
    polygon = np.cos(np.pi / sides) / np.cos(local)
    return 1 + (polygon - 1) * blend


def revolve(profile, sides, height, material):
    theta = np.arange(SEGMENTS) / SEGMENTS * 2 * np.pi
    rings = []
    for r, y in profile:
        blend = np.clip((1 - y / height) / (1 - RIM_ROUND_HEIGHT), 0, 1)
        factor = facet_factor(theta, sides, blend) if sides else 1
        rings.append(np.stack([r * factor * np.cos(theta), np.full(SEGMENTS, y), r * factor * np.sin(theta)], -1))
    vertices = np.concatenate(rings)

    faces = []
    s = np.arange(SEGMENTS)
    for k in range(len(profile) - 1):
        a = k * SEGMENTS + s
        b = k * SEGMENTS + (s + 1) % SEGMENTS
        c = a + SEGMENTS
        d = b + SEGMENTS
        faces += [np.stack([a, c, b], -1), np.stack([b, c, d], -1)]
    mesh = trimesh.Trimesh(vertices=vertices, faces=np.concatenate(faces), process=False)
    mesh.visual = trimesh.visual.TextureVisuals(material=material)
    return mesh


def build_glass_glb(side_cutout: Image.Image, height_m=0.14, sides=8) -> bytes:
    heights, radii = silhouette_profile(side_cutout, height_m)
    radii = np.maximum(radii, 0.004)

    outer = list(zip(radii, heights))
    inner_radii = np.maximum(radii - WALL, 0.001)
    inner_floor = BASE
    inner = [(r, y) for r, y in zip(inner_radii, heights) if y >= inner_floor]
    inner = [(0.0, inner_floor)] + inner

    outer_bottom = [(0.0, 0.0)] + outer
    profile = outer_bottom + inner[::-1]

    material = trimesh.visual.material.PBRMaterial(
        baseColorFactor=[215, 232, 230, 70],
        metallicFactor=0.0,
        roughnessFactor=0.04,
        alphaMode="BLEND",
        doubleSided=True,
    )
    mesh = revolve(profile, sides, height_m, material)
    mesh.merge_vertices()
    _ = mesh.vertex_normals

    scene = trimesh.Scene()
    scene.add_geometry(mesh, node_name="vaso", geom_name="vaso")
    return scene.export(file_type="glb")
