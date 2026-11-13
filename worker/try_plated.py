import sys
from pathlib import Path

import trimesh

from assemble import build_plated_glb

scene = trimesh.load(sys.argv[1])
mesh = next(iter(scene.geometry.values()))
Path(sys.argv[2]).write_bytes(build_plated_glb(mesh))
print("ok", Path(sys.argv[2]).stat().st_size)
