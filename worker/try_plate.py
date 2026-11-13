import sys
from pathlib import Path
from PIL import Image
from plate import build_plate_glb

source = Image.open(sys.argv[1])
circle = {"cx": 395, "cy": 620, "r": 345}
Path(sys.argv[2]).write_bytes(build_plate_glb(source, circle, "cuda"))
print("ok", Path(sys.argv[2]).stat().st_size)
