import sys
from pathlib import Path

from PIL import Image

from lathe import build_glass_glb

Path(sys.argv[2]).write_bytes(build_glass_glb(Image.open(sys.argv[1]), float(sys.argv[3]) if len(sys.argv) > 3 else 0.14))
print("ok")
