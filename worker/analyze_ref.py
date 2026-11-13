import sys, time
import numpy as np, trimesh
t = time.time()
s = trimesh.load(sys.argv[1])
g = next(iter(s.geometry.values()))
print("load", round(time.time() - t, 1), "s", len(g.vertices), "verts", len(g.faces), "faces")
print("watertight", g.is_watertight, "winding", g.is_winding_consistent)
areas = g.area_faces
print("degenerate faces", int((areas < 1e-12).sum()), "median area", float(np.median(areas)))
comps = trimesh.graph.connected_components(g.face_adjacency, nodes=np.arange(len(g.faces)), min_len=1)
sizes = sorted((len(c) for c in comps), reverse=True)
print("components", len(comps), "largest", sizes[:8], "tiny(<200 faces)", sum(1 for x in sizes if x < 200))
big = max(comps, key=len)
b = g.submesh([big], append=True)
print("largest comp bounds", b.bounds.round(3).tolist(), "centroid y", b.centroid.round(3))
uv = g.visual.uv
print("uv range", uv.min(0), uv.max(0))
