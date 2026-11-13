import os
import numpy as np
from PIL import Image
from segment_anything import sam_model_registry, SamPredictor

rgb = np.array(Image.open("../data/dishes-src/fideos.png").convert("RGB"))
T = os.environ["TEMP"]
sam = sam_model_registry["vit_b"](checkpoint="models/sam_vit_b_01ec64.pth").to("cuda")
pred = SamPredictor(sam)
pred.set_image(rgb)
cx, cy, r = 395, 620, 345
box = np.array([cx - r, cy - r, cx + r, cy + r], float)
masks, scores, _ = pred.predict(box=box, multimask_output=True)
sil = masks[scores.argmax()]
print("sil", sil.mean())
ys, xs = np.nonzero(sil)
c = np.array([xs.mean(), ys.mean()])
rx, ry = (xs.max() - xs.min()) / 2, (ys.max() - ys.min()) / 2
pos, neg = [], []
for a in np.linspace(0, 2 * np.pi, 12, endpoint=False):
    p = c + np.array([np.cos(a) * rx * 0.86, np.sin(a) * ry * 0.86])
    if sil[int(p[1]), int(p[0])]: pos.append(p)
neg = [c, c + [0, ry * 0.15], c + [-rx * 0.25, 0], c + [rx * 0.25, -ry * 0.1]]
pts = np.array(pos + neg); lab = np.array([1] * len(pos) + [0] * len(neg))
masks2, scores2, _ = pred.predict(point_coords=pts, point_labels=lab, multimask_output=True)
tiles = []
for i, (m, s) in enumerate(zip(masks2, scores2)):
    print(i, round(float(s), 3), round(m.mean() * 100, 1))
    food = sil & ~m
    over = rgb.copy(); over[food] = (over[food] * 0.4 + np.array([0, 0, 255]) * 0.6).astype(np.uint8)
    tiles.append(Image.fromarray(over).resize((256, 455)))
sheet = Image.new("RGB", (256 * len(tiles), 455))
for i, t in enumerate(tiles): sheet.paste(t, (256 * i, 0))
sheet.save(f"{T}/seg3.png")
