import numpy as np
import torch
from skimage.measure import marching_cubes as _marching_cubes


def marching_cubes(volume, threshold):
    grid = volume.detach().float().cpu().numpy()
    verts, faces, _, _ = _marching_cubes(grid, level=threshold)
    return torch.from_numpy(verts.astype(np.float32)), torch.from_numpy(faces.astype(np.int64))
