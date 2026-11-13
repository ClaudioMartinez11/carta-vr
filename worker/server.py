import base64
import io
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "shims"))
sys.path.insert(0, str(HERE / "TripoSR"))

import numpy as np
import torch
import trimesh
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from PIL import Image, ImageDraw
from plate import build_plate_glb
from pydantic import BaseModel
from relief import build_relief_glb
from tsr.bake_texture import bake_texture
from tsr.system import TSR
from tsr.utils import remove_background, resize_foreground, to_gradio_3d_orientation

DEVICE = "cuda:0" if torch.cuda.is_available() else "cpu"
MC_RESOLUTION = int(os.environ.get("TRIPOSR_MC_RESOLUTION", 256))
TEXTURE_RESOLUTION = int(os.environ.get("TRIPOSR_TEXTURE_RESOLUTION", 1024))
FOREGROUND_RATIO = 0.85

model = TSR.from_pretrained("stabilityai/TripoSR", config_name="config.yaml", weight_name="model.ckpt")
model.renderer.set_chunk_size(8192)
model.to(DEVICE)
rembg_session = None

app = FastAPI()


class GenerateRequest(BaseModel):
    image_base64: str


class PlateRequest(BaseModel):
    image_base64: str
    circle: dict


def circular_rgba(png_bytes):
    image = Image.open(io.BytesIO(png_bytes)).convert("RGBA")
    w, h = image.size
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, w - 1, h - 1), fill=255)
    image.putalpha(mask)
    return image


def prepare_input(image):
    image = remove_background(image, rembg_session)
    image = resize_foreground(image, FOREGROUND_RATIO)
    rgba = np.array(image).astype(np.float32) / 255.0
    rgb = rgba[:, :, :3] * rgba[:, :, 3:4] + (1 - rgba[:, :, 3:4]) * 0.5
    return Image.fromarray((rgb * 255.0).astype(np.uint8))


@app.post("/generate")
def generate(req: GenerateRequest):
    try:
        source = circular_rgba(base64.b64decode(req.image_base64))
    except Exception:
        raise HTTPException(status_code=400, detail="Imagen inválida")

    image = prepare_input(source)
    with torch.no_grad():
        scene_codes = model([image], device=DEVICE)
        mesh = model.extract_mesh(scene_codes, False, resolution=MC_RESOLUTION)[0]
        baked = bake_texture(mesh, model, scene_codes[0], TEXTURE_RESOLUTION)

    vertices = mesh.vertices[baked["vmapping"]]
    normals = mesh.vertex_normals[baked["vmapping"]]
    texture = Image.fromarray((baked["colors"] * 255.0).astype(np.uint8)).transpose(Image.FLIP_TOP_BOTTOM)
    textured = trimesh.Trimesh(
        vertices=vertices,
        faces=baked["indices"],
        vertex_normals=normals,
        visual=trimesh.visual.TextureVisuals(uv=baked["uvs"], image=texture),
        process=False,
    )
    to_gradio_3d_orientation(textured)

    glb = textured.export(file_type="glb")
    return Response(content=glb, media_type="model/gltf-binary")


@app.post("/plate")
def plate(req: PlateRequest):
    try:
        source = Image.open(io.BytesIO(base64.b64decode(req.image_base64))).convert("RGB")
    except Exception:
        raise HTTPException(status_code=400, detail="Imagen inválida")

    try:
        glb = build_plate_glb(source, req.circle, DEVICE)
    except ValueError as err:
        raise HTTPException(status_code=422, detail=str(err))
    return Response(content=glb, media_type="model/gltf-binary")


@app.post("/relief")
def relief(req: GenerateRequest):
    try:
        source = Image.open(io.BytesIO(base64.b64decode(req.image_base64))).convert("RGB")
    except Exception:
        raise HTTPException(status_code=400, detail="Imagen inválida")

    try:
        glb = build_relief_glb(source, DEVICE)
    except ValueError as err:
        raise HTTPException(status_code=422, detail=str(err))
    return Response(content=glb, media_type="model/gltf-binary")
