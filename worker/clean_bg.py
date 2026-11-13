import sys

import numpy as np
import rembg
from PIL import Image

session = rembg.new_session("u2net")
for source, out in zip(sys.argv[1::2], sys.argv[2::2]):
    image = Image.open(source).convert("RGB")
    cut = rembg.remove(image, session=session)
    alpha = np.array(cut)[..., 3]
    box = cut.getbbox()
    cut.save(out)
    print(out, cut.size, "bbox", box, "opaque%", round((alpha > 127).mean() * 100, 1))
