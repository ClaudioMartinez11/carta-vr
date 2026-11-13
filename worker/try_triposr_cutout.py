import sys

import numpy as np
import torch
import trimesh
from PIL import Image

from server import model, DEVICE, MC_RESOLUTION, TEXTURE_RESOLUTION
from tsr.bake_texture import bake_texture
from tsr.utils import resize_foreground, to_gradio_3d_orientation

source, out = sys.argv[1], sys.argv[2]
cut = Image.open(source).convert("RGBA")
foreground = resize_foreground(cut, 0.85)
arr = np.array(foreground).astype(np.float32) / 255.0
image = Image.fromarray(((arr[..., :3] * arr[..., 3:4] + (1 - arr[..., 3:4]) * 0.5) * 255).astype(np.uint8))

with torch.no_grad():
    codes = model([image], device=DEVICE)
    mesh = model.extract_mesh(codes, False, resolution=MC_RESOLUTION)[0]
    baked = bake_texture(mesh, model, codes[0], TEXTURE_RESOLUTION)

texture = Image.fromarray((baked["colors"] * 255).astype(np.uint8)).transpose(Image.FLIP_TOP_BOTTOM)
textured = trimesh.Trimesh(
    vertices=mesh.vertices[baked["vmapping"]],
    faces=baked["indices"],
    vertex_normals=mesh.vertex_normals[baked["vmapping"]],
    visual=trimesh.visual.TextureVisuals(uv=baked["uvs"], image=texture),
    process=False,
)
to_gradio_3d_orientation(textured)
textured.apply_translation(-textured.bounds.mean(axis=0))
textured.apply_scale(1.6 / (textured.bounds[1] - textured.bounds[0]).max())
textured.export(out)
print("ok", textured.bounds[1] - textured.bounds[0])
