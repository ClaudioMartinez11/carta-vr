import sys, os
import numpy as np
from PIL import Image
from segment_anything import sam_model_registry, SamPredictor

rgb = np.array(Image.open("../data/dishes-src/fideos.png").convert("RGB"))
T = os.environ["TEMP"]
sam = sam_model_registry["vit_b"](checkpoint="models/sam_vit_b_01ec64.pth").to("cuda")
pred = SamPredictor(sam)
pred.set_image(rgb)
cx, cy, r = 395, 620, 345
box = np.array([cx - r, cy - r * 0.97, cx + r, cy + r * 0.97])
cases = {
  "box": dict(box=box),
  "boxpt": dict(box=box, point_coords=np.array([[110, 700], [650, 650], [400, 880]]), point_labels=np.ones(3, int)),
}
tiles = []
for name, kw in cases.items():
    masks, scores, _ = pred.predict(multimask_output=True, **kw)
    for i, (m, s) in enumerate(zip(masks, scores)):
        print(name, i, round(float(s), 3), round(m.mean() * 100, 1))
        over = rgb.copy(); over[m] = (over[m] * 0.4 + np.array([255, 0, 0]) * 0.6).astype(np.uint8)
        tiles.append(Image.fromarray(over).resize((256, 455)))
sheet = Image.new("RGB", (256 * len(tiles), 455))
for i, t in enumerate(tiles): sheet.paste(t, (256 * i, 0))
sheet.save(f"{T}/seg2.png")
