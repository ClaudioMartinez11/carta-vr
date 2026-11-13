import os
from pathlib import Path

import numpy as np
import torch
import trimesh
from PIL import Image, ImageFilter
from scipy import ndimage
from scipy.spatial import Delaunay
from segment_anything import SamPredictor, sam_model_registry
from skimage.measure import find_contours

from relief import FOOD_MAX, PLATE_TOP, residual_height, stepped_heights

SAM_CHECKPOINT = Path(__file__).resolve().parent / "models" / "sam_vit_b_01ec64.pth"
MAX_TEXTURE_SIDE = 2048
MARGIN_PX = 6
GRID_PX = 4.0
CONTOUR_STEP_PX = 3.0
ASPECT_RANGE = (0.9, 1.4)
RIM_FRACTION = 0.5
FOOD_AREA_LIMIT = 0.8
GLASS_ROUGHNESS = 0.12
FOOD_ROUGHNESS = 0.6
FOOD_SCALE = 1.8
RELIEF_SMOOTH_PX = 7.0
DOME_PX = 40.0

_predictor = None


def _load_sam(device):
    global _predictor
    if _predictor is None:
        sam = sam_model_registry["vit_b"](checkpoint=str(SAM_CHECKPOINT)).to(device).eval()
        _predictor = SamPredictor(sam)
    return _predictor


def _largest_component(mask):
    components, count = ndimage.label(mask)
    if count == 0:
        raise ValueError("No se detectó el plato")
    sizes = np.bincount(components.ravel())
    sizes[0] = 0
    return components == sizes.argmax()


def segment_plate(rgb, circle, device):
    predictor = _load_sam(device)
    predictor.set_image(rgb)
    cx, cy, r = circle["cx"], circle["cy"], circle["r"]
    box = np.array([cx - r, cy - r, cx + r, cy + r], dtype=float)
    masks, scores, _ = predictor.predict(box=box, multimask_output=True)
    silhouette = _largest_component(ndimage.binary_fill_holes(masks[int(scores.argmax())]))

    ys, xs = np.nonzero(silhouette)
    center = np.array([xs.mean(), ys.mean()])
    rx, ry = (xs.max() - xs.min()) / 2, (ys.max() - ys.min()) / 2
    positive = []
    for angle in np.linspace(0, 2 * np.pi, 12, endpoint=False):
        point = center + [np.cos(angle) * rx * 0.86, np.sin(angle) * ry * 0.86]
        if silhouette[int(point[1]), int(point[0])]:
            positive.append(point)
    negative = [center, center + [0, ry * 0.15], center + [-rx * 0.25, 0], center + [rx * 0.25, -ry * 0.1]]
    if not positive:
        raise ValueError("No se pudo separar la comida del plato")

    points = np.array(positive + negative)
    labels = np.array([1] * len(positive) + [0] * len(negative))
    glass_masks, glass_scores, _ = predictor.predict(point_coords=points, point_labels=labels, multimask_output=True)

    best, best_score = None, -1.0
    for glass, score in zip(glass_masks, glass_scores):
        food = silhouette & ~glass
        if FOOD_AREA_LIMIT * silhouette.sum() > glass.sum() and food.sum() > 0.03 * silhouette.sum() and score > best_score:
            best, best_score = food, score
    if best is None:
        raise ValueError("No se detectó comida sobre el plato")

    food = ndimage.binary_closing(best, iterations=5)
    food = ndimage.binary_opening(food, iterations=4)
    food = ndimage.binary_fill_holes(_largest_component(food))
    smooth = ndimage.gaussian_filter(silhouette.astype(float), 2.0) > 0.5
    smooth = ndimage.binary_erosion(smooth, iterations=1)
    return _largest_component(smooth), food & smooth


def resample_contour(mask):
    contours = find_contours(ndimage.gaussian_filter(mask.astype(float), 1.5), 0.5)
    contour = max(contours, key=len)
    if np.allclose(contour[0], contour[-1]):
        contour = contour[:-1]
    closed = np.vstack([contour, contour[:1]])
    lengths = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(closed, axis=0), axis=1))])
    count = max(int(lengths[-1] / CONTOUR_STEP_PX), 64)
    targets = np.linspace(0, lengths[-1], count, endpoint=False)
    return np.stack([np.interp(targets, lengths, closed[:, 0]), np.interp(targets, lengths, closed[:, 1])], -1)


def smoothstep(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def build_plate_glb(source: Image.Image, circle: dict, device) -> bytes:
    rgb_full = np.array(source.convert("RGB"))
    silhouette_full, food_full = segment_plate(rgb_full, circle, device)

    ys, xs = np.nonzero(silhouette_full)
    top, bottom = max(ys.min() - MARGIN_PX, 0), min(ys.max() + MARGIN_PX + 1, rgb_full.shape[0])
    left, right = max(xs.min() - MARGIN_PX, 0), min(xs.max() + MARGIN_PX + 1, rgb_full.shape[1])
    rgb = rgb_full[top:bottom, left:right]
    silhouette = silhouette_full[top:bottom, left:right]
    food = food_full[top:bottom, left:right]
    height, width = silhouette.shape

    sil_ys, sil_xs = np.nonzero(silhouette)
    plate_w = sil_xs.max() - sil_xs.min()
    plate_h = sil_ys.max() - sil_ys.min()
    stretch = float(np.clip(plate_w / max(plate_h, 1), *ASPECT_RANGE))
    half = max(plate_w, plate_h * stretch) / 2
    center_col, center_row = (sil_xs.max() + sil_xs.min()) / 2, (sil_ys.max() + sil_ys.min()) / 2

    residual = residual_height(rgb, food, silhouette, device)
    relief = stepped_heights(rgb, food, residual)
    dome = smoothstep(ndimage.distance_transform_edt(food) / DOME_PX)
    relief = ndimage.gaussian_filter(relief, RELIEF_SMOOTH_PX) * (0.55 + 0.45 * dome) * FOOD_SCALE

    edge_distance = ndimage.distance_transform_edt(silhouette)
    rim_width = max(edge_distance.max() * RIM_FRACTION, 1.0)
    base_surface = PLATE_TOP * (0.72 + 0.28 * smoothstep(1 - edge_distance / rim_width))
    surface = base_surface + relief * (edge_distance > 2)

    contour = resample_contour(silhouette)
    grid_rows, grid_cols = np.mgrid[GRID_PX / 2 : height : GRID_PX, GRID_PX / 2 : width : GRID_PX]
    grid = np.stack([grid_rows.ravel(), grid_cols.ravel()], -1)
    sample_inside = ndimage.map_coordinates(edge_distance, grid.T, order=1) > CONTOUR_STEP_PX * 0.9
    points = np.concatenate([contour, grid[sample_inside]])

    heights = ndimage.map_coordinates(surface, points.T, order=1, mode="nearest")
    heights[: len(contour)] = PLATE_TOP
    plan_x = (points[:, 1] - center_col) / half
    plan_z = (points[:, 0] - center_row) * stretch / half
    vertices = np.stack([plan_x, heights, plan_z], -1)
    uv = np.stack([points[:, 1] / (width - 1), 1 - points[:, 0] / (height - 1)], -1)

    triangles = Delaunay(points).simplices
    centroids = points[triangles].mean(axis=1)
    inside = ndimage.map_coordinates(silhouette.astype(float), centroids.T, order=1) > 0.5
    triangles = triangles[inside]
    is_food = ndimage.map_coordinates(food.astype(float), points[triangles].mean(axis=1).T, order=1) > 0.5

    edge_a, edge_b = vertices[triangles[:, 1]] - vertices[triangles[:, 0]], vertices[triangles[:, 2]] - vertices[triangles[:, 0]]
    if np.cross(edge_a, edge_b)[:, 1].mean() < 0:
        triangles = triangles[:, ::-1]

    texture_image = Image.fromarray(rgb)
    scale = MAX_TEXTURE_SIDE / max(texture_image.size)
    if scale < 1:
        texture_image = texture_image.resize((round(width * scale), round(height * scale)), Image.LANCZOS)
    texture_image = texture_image.filter(ImageFilter.UnsharpMask(radius=1.4, percent=55, threshold=2))

    full = trimesh.Trimesh(vertices=vertices, faces=triangles, process=False)
    normals = np.asarray(full.vertex_normals)

    def top_part(selector, roughness):
        material = trimesh.visual.material.PBRMaterial(
            baseColorTexture=texture_image, metallicFactor=0.0, roughnessFactor=roughness, doubleSided=True
        )
        part = trimesh.Trimesh(vertices=vertices, faces=triangles[selector], vertex_normals=normals, process=False)
        part.visual = trimesh.visual.TextureVisuals(uv=uv, material=material)
        return part

    band = silhouette & (edge_distance > 2) & (edge_distance < 10)
    tone = np.median(rgb[band], axis=0) / 255.0 if band.any() else np.array([0.4, 0.5, 0.6])
    body = plate_body_from_contour(contour, center_col, center_row, stretch, half, np.clip(tone * 0.9, 0, 1))

    scene = trimesh.Scene()
    if (~is_food).any():
        scene.add_geometry(top_part(~is_food, GLASS_ROUGHNESS), node_name="plato_superficie", geom_name="plato_superficie")
    if is_food.any():
        scene.add_geometry(top_part(is_food, FOOD_ROUGHNESS), node_name="comida", geom_name="comida")
    scene.add_geometry(body, node_name="plato", geom_name="plato")
    return scene.export(file_type="glb")


def plate_body_from_contour(contour, center_col, center_row, stretch, half, color):
    base_x = (contour[:, 1] - center_col) / half
    base_z = (contour[:, 0] - center_row) * stretch / half
    count = len(contour)
    rim = PLATE_TOP
    profile = [
        (1.0, rim),
        (1.0, rim - 0.012),
        (0.99, rim - 0.034),
        (0.64, 0.016),
        (0.58, 0.0),
    ]
    rings = [np.stack([base_x * k, np.full(count, h), base_z * k], -1) for k, h in profile]
    vertices = np.concatenate(rings + [[[0, 0, 0]]])
    center = len(vertices) - 1

    faces = []
    index = np.arange(count)
    for k in range(len(profile) - 1):
        a = k * count + index
        b = k * count + (index + 1) % count
        c = a + count
        d = b + count
        faces += [np.stack([a, b, c], -1), np.stack([b, d, c], -1)]
    last = (len(profile) - 1) * count
    faces.append(np.stack([np.full(count, center), last + index, last + (index + 1) % count], -1))
    faces = np.concatenate(faces)

    wall = faces[count * 2 : count * 4]
    wall_points = vertices[wall].mean(axis=1)
    wall_normals = np.cross(vertices[wall[:, 1]] - vertices[wall[:, 0]], vertices[wall[:, 2]] - vertices[wall[:, 0]])
    radial = wall_points * [1, 0, 1]
    if (wall_normals * radial).sum() < 0:
        faces = faces[:, ::-1]

    material = trimesh.visual.material.PBRMaterial(
        baseColorFactor=[*(np.append(color, 1.0) * 255).astype(int)],
        metallicFactor=0.0,
        roughnessFactor=GLASS_ROUGHNESS,
        doubleSided=True,
    )
    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=False)
    mesh.visual = trimesh.visual.TextureVisuals(material=material)
    _ = mesh.vertex_normals
    return mesh
