import sys
import zipfile

from pxr import Ar, Sdf, Usd, UsdGeom, UsdShade

path = sys.argv[1]

with zipfile.ZipFile(path) as archive:
    infos = archive.infolist()
    print("archivos", [(i.filename, i.file_size, "STORED" if i.compress_type == 0 else "COMPRIMIDO") for i in infos])
    with open(path, "rb") as handle:
        raw = handle.read()
    for info in infos:
        name_length = int.from_bytes(raw[info.header_offset + 26 : info.header_offset + 28], "little")
        extra_length = int.from_bytes(raw[info.header_offset + 28 : info.header_offset + 30], "little")
        data_offset = info.header_offset + 30 + name_length + extra_length
        print("  ", info.filename, "alineado a 64:", data_offset % 64 == 0, "crc ok:", archive.testzip() is None)

stage = Usd.Stage.Open(path)
meshes = [p for p in stage.Traverse() if p.IsA(UsdGeom.Mesh)]
print("meshes", len(meshes), "metersPerUnit", UsdGeom.GetStageMetersPerUnit(stage), "up", UsdGeom.GetStageUpAxis(stage), "defaultPrim", stage.GetDefaultPrim().GetPath())
bounds = UsdGeom.BBoxCache(Usd.TimeCode.Default(), ["default"]).ComputeWorldBound(stage.GetPseudoRoot()).ComputeAlignedRange()
print("tamaño (m)", [round(v, 3) for v in (bounds.GetMax() - bounds.GetMin())], "min y", round(bounds.GetMin()[1], 4))

faces = 0
for mesh_prim in meshes:
    mesh = UsdGeom.Mesh(mesh_prim)
    counts = mesh.GetFaceVertexCountsAttr().Get()
    indices = mesh.GetFaceVertexIndicesAttr().Get()
    points = mesh.GetPointsAttr().Get()
    faces += len(counts)
    assert len(indices) == sum(counts), "indices no coinciden con caras"
    assert max(indices) < len(points), "índice fuera de rango"
    binding = UsdShade.MaterialBindingAPI(mesh_prim).ComputeBoundMaterial()[0]
    print("mesh", mesh_prim.GetPath(), "caras", len(counts), "vertices", len(points), "material", binding.GetPath() if binding else None)
print("caras totales", faces)

for prim in stage.Traverse():
    if prim.GetTypeName() == "Shader" and prim.GetAttribute("info:id").Get() == "UsdUVTexture":
        asset = prim.GetAttribute("inputs:file").Get()
        resolved = Ar.GetResolver().Resolve(asset.path) if False else asset.resolvedPath
        print("textura", asset.path, "->", "resuelta" if resolved else "NO RESUELTA")
