import os
from pathlib import Path

import numpy as np
import torch
import trimesh
from PIL import Image
from scipy import ndimage
from scipy.cluster.vq import kmeans2
from skimage.color import rgb2hsv, rgb2lab
from transformers import DPTForDepthEstimation, DPTImageProcessor

DEPTH_MODEL = "Intel/dpt-hybrid-midas"

TILT_STRETCH = float(os.environ.get("RELIEF_TILT", 1.3))
TEXTURE_RADIUS = 0.97
PLATE_TOP = 0.06
FOOD_MIN = 0.03
FOOD_MAX = 0.10
EDGE_RAMP_PX = 14
RINGS = 224
SEGMENTS = 384
CLUSTERS = 5
PLATE_SATURATION = 0.14
PLATE_VALUE = 0.70

_depth = None


def _load_depth(device):
    global _depth
    if _depth is None:
        processor = DPTImageProcessor.from_pretrained(DEPTH_MODEL)
        model = DPTForDepthEstimation.from_pretrained(DEPTH_MODEL).to(device).eval()
        _depth = (processor, model)
    return _depth


def plate_height(r):
    t = np.clip((r - 0.45) / 0.5, 0, 1)
    return PLATE_TOP * (0.72 + 0.28 * t * t * (3 - 2 * t))


def relief_window(r):
    t = np.clip((0.95 - r) / 0.07, 0, 1)
    return t * t * (3 - 2 * t)


def image_to_plan(size):
    rows, cols = np.mgrid[0:size, 0:size]
    x = cols / (size - 1) * 2 - 1
    z = (rows / (size - 1) * 2 - 1) * TILT_STRETCH
    return x, z


def food_mask(rgb, inside):
    hsv = rgb2hsv(rgb)
    plate = (hsv[..., 1] < PLATE_SATURATION) & (hsv[..., 2] > PLATE_VALUE)
    mask = ~plate & inside
    mask = ndimage.binary_closing(mask, iterations=4)
    mask = ndimage.binary_opening(mask, iterations=7)
    components, count = ndimage.label(mask)
    if count == 0:
        raise ValueError("No se detectó comida sobre el plato")
    sizes = np.bincount(components.ravel())
    sizes[0] = 0
    keep = sizes >= 0.01 * inside.sum()
    keep[0] = False
    return ndimage.binary_fill_holes(keep[components])


def residual_height(rgb, mask, inside, device):
    processor, model = _load_depth(device)
    inputs = processor(images=Image.fromarray(rgb), return_tensors="pt").to(device)
    with torch.no_grad():
        predicted = model(**inputs).predicted_depth
    depth = torch.nn.functional.interpolate(
        predicted.unsqueeze(1), size=rgb.shape[:2], mode="bicubic", align_corners=False
    )[0, 0].cpu().numpy()
    depth = ndimage.gaussian_filter(depth, 3)

    rows, cols = np.mgrid[0 : rgb.shape[0], 0 : rgb.shape[1]]
    ground = inside & ~ndimage.binary_dilation(mask, iterations=12)
    if ground.sum() < 500:
        ground = inside & ~mask
    design = np.stack([cols[ground], rows[ground], np.ones(ground.sum())], axis=1)
    coef, *_ = np.linalg.lstsq(design, depth[ground], rcond=None)
    plane = coef[0] * cols + coef[1] * rows + coef[2]
    residual = np.clip(depth - plane, 0, None)
    top = np.percentile(residual[mask], 98)
    return np.clip(residual / max(top, 1e-6), 0, 1)


def stepped_heights(rgb, mask, residual):
    lab = rgb2lab(rgb)
    pixels = lab[mask]
    sample = pixels[np.random.default_rng(0).choice(len(pixels), min(20000, len(pixels)), replace=False)]
    k = min(CLUSTERS, max(2, len(sample) // 50))
    centroids, _ = kmeans2(sample, k, minit="++", seed=0)

    distances = ((lab[..., None, :] - centroids) ** 2).sum(-1)
    labels = distances.argmin(-1)
    labels = ndimage.median_filter(labels, size=17)

    medians = np.array([np.median(residual[mask & (labels == i)]) if (mask & (labels == i)).any() else 0 for i in range(k)])
    order = medians.argsort().argsort()
    rank = order / max(k - 1, 1)
    span = medians.max() - medians.min()
    level = (medians - medians.min()) / span if span > 1e-6 else rank
    step = FOOD_MIN + (FOOD_MAX - FOOD_MIN) * (0.6 * rank + 0.4 * level)

    target = np.where(mask, step[labels], 0.0)
    weight = ndimage.gaussian_filter(mask.astype(float), 5)
    smooth = ndimage.gaussian_filter(target, 5) / np.maximum(weight, 1e-3)
    detail = (FOOD_MAX - FOOD_MIN) * 0.08 * ndimage.gaussian_filter(residual, 8)
    ramp = np.clip(ndimage.distance_transform_edt(mask) / EDGE_RAMP_PX, 0, 1)
    return (smooth + detail) * ramp * mask


def top_surface(rgb, relief):
    size = rgb.shape[0]
    radii = np.arange(1, RINGS + 1) / RINGS * TEXTURE_RADIUS
    theta = np.arange(SEGMENTS) / SEGMENTS * 2 * np.pi
    rr, tt = np.meshgrid(radii, theta, indexing="ij")
    x = rr * np.cos(tt)
    z = rr * np.sin(tt)

    cols = (x + 1) / 2 * (size - 1)
    rows = (z / TILT_STRETCH + 1) / 2 * (size - 1)
    sampled = ndimage.map_coordinates(relief, [rows, cols], order=1, mode="nearest")
    y = plate_height(rr) + sampled * relief_window(rr)

    center_height = plate_height(0.0) + relief[size // 2, size // 2]
    vertices = np.concatenate([[[0, center_height, 0]], np.stack([x, y, z], -1).reshape(-1, 3)])
    uv = np.concatenate([[[0.5, 0.5]], np.stack([cols / (size - 1), 1 - rows / (size - 1)], -1).reshape(-1, 2)])

    faces = []
    for s in range(SEGMENTS):
        faces.append([0, 1 + (s + 1) % SEGMENTS, 1 + s])
    ring = np.arange(RINGS - 1)[:, None] * SEGMENTS + 1
    s = np.arange(SEGMENTS)[None, :]
    a = ring + s
    b = ring + (s + 1) % SEGMENTS
    c = a + SEGMENTS
    d = b + SEGMENTS
    faces = np.concatenate([np.array(faces), np.stack([a, b, c], -1).reshape(-1, 3), np.stack([b, d, c], -1).reshape(-1, 3)])

    material = trimesh.visual.material.PBRMaterial(
        baseColorTexture=Image.fromarray(rgb), metallicFactor=0.0, roughnessFactor=0.55, doubleSided=True
    )
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    mesh.visual = trimesh.visual.TextureVisuals(uv=uv, material=material)
    return mesh, float(plate_height(TEXTURE_RADIUS))


def plate_body(rim_height, color):
    profile = [
        (TEXTURE_RADIUS, rim_height),
        (1.0, rim_height - 0.012),
        (0.99, rim_height - 0.034),
        (0.64, 0.016),
        (0.58, 0.0),
        (0.04, 0.0),
    ]
    theta = np.arange(SEGMENTS) / SEGMENTS * 2 * np.pi
    vertices = []
    for r, h in profile:
        vertices.append(np.stack([r * np.cos(theta), np.full(SEGMENTS, h), r * np.sin(theta)], -1))
    ring_heights = np.array([h for _, h in profile])
    vertices = np.concatenate(vertices + [[[0, 0, 0]]])
    center = len(vertices) - 1

    faces = []
    s = np.arange(SEGMENTS)
    for k in range(len(profile) - 1):
        a = k * SEGMENTS + s
        b = k * SEGMENTS + (s + 1) % SEGMENTS
        c = a + SEGMENTS
        d = b + SEGMENTS
        faces += [np.stack([a, b, c], -1), np.stack([b, d, c], -1)]
    last = (len(profile) - 1) * SEGMENTS
    faces.append(np.stack([np.full(SEGMENTS, center), last + s, last + (s + 1) % SEGMENTS], -1))

    material = trimesh.visual.material.PBRMaterial(
        baseColorFactor=color, metallicFactor=0.0, roughnessFactor=0.35, doubleSided=True
    )
    mesh = trimesh.Trimesh(vertices=vertices, faces=np.concatenate(faces), process=False)
    mesh.visual = trimesh.visual.TextureVisuals(material=material)
    return mesh


def build_relief_glb(source: Image.Image, device) -> bytes:
    rgb = np.array(source.convert("RGB"))
    size = rgb.shape[0]
    x, z = image_to_plan(size)
    inside = x**2 + z**2 <= TEXTURE_RADIUS**2

    mask = food_mask(rgb, inside)
    residual = residual_height(rgb, mask, inside, device)
    relief = stepped_heights(rgb, mask, residual)

    top, rim_height = top_surface(rgb, relief)
    plate_pixels = rgb[inside & ~mask]
    tone = np.median(plate_pixels, axis=0) / 255.0 if len(plate_pixels) else np.array([0.93, 0.94, 0.95])
    body = plate_body(rim_height, [*np.clip(tone * 0.98 + 0.02, 0, 1), 1.0])
    _ = top.vertex_normals, body.vertex_normals

    scene = trimesh.Scene()
    scene.add_geometry(top, node_name="comida", geom_name="comida")
    scene.add_geometry(body, node_name="plato", geom_name="plato")
    return scene.export(file_type="glb")
