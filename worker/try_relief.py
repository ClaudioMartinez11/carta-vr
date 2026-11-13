import sys
from pathlib import Path

import torch
from PIL import Image

from relief import build_relief_glb

source, out = sys.argv[1], sys.argv[2]
device = "cuda:0" if torch.cuda.is_available() else "cpu"
Path(out).write_bytes(build_relief_glb(Image.open(source), device))
print("ok", Path(out).stat().st_size)
