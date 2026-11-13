import sys
import numpy as np
import torch
import rembg
from PIL import Image
from segment_anything import sam_model_registry, SamPredictor

src = Image.open(sys.argv[1]).convert("RGB")
rgb = np.array(src)
h, w = rgb.shape[:2]
out = sys.argv[2]

cut = rembg.remove(src, session=rembg.new_session("u2net"))
alpha = np.array(cut)[..., 3] > 127
Image.fromarray((alpha * 255).astype(np.uint8)).save(out + "-rembg.png")

sam = sam_model_registry["vit_b"](checkpoint="models/sam_vit_b_01ec64.pth").to("cuda")
pred = SamPredictor(sam)
pred.set_image(rgb)
pts = np.array([[w * 0.5, h * 0.42], [w * 0.5, h * 0.52]])
masks, scores, _ = pred.predict(point_coords=pts, point_labels=np.ones(len(pts), int), multimask_output=True)
for i, (m, s) in enumerate(zip(masks, scores)):
    print(i, round(float(s), 3), round(m.mean() * 100, 1))
    Image.fromarray((m * 255).astype(np.uint8)).save(f"{out}-sam{i}.png")
