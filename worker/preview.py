import io
import sys

import moderngl
import numpy as np
import trimesh
from PIL import Image

VERTEX = """
#version 330
uniform mat4 mvp;
in vec3 position;
in vec3 normal;
in vec2 uv;
out vec3 v_normal;
out vec2 v_uv;
void main() {
    v_normal = normal;
    v_uv = uv;
    gl_Position = mvp * vec4(position, 1.0);
}
"""

FRAGMENT = """
#version 330
uniform sampler2D tex;
uniform vec4 base;
uniform bool use_tex;
in vec3 v_normal;
in vec2 v_uv;
out vec4 color;
void main() {
    vec3 n = normalize(v_normal);
    if (!gl_FrontFacing) n = -n;
    vec3 light = normalize(vec3(0.4, 1.0, 0.6));
    float diffuse = max(dot(n, light), 0.0) * 0.7 + 0.35;
    vec4 albedo = use_tex ? texture(tex, v_uv) : base;
    color = vec4(albedo.rgb * diffuse, 1.0);
}
"""


def perspective(fov, aspect, near, far):
    f = 1 / np.tan(np.radians(fov) / 2)
    return np.array(
        [[f / aspect, 0, 0, 0], [0, f, 0, 0], [0, 0, (far + near) / (near - far), 2 * far * near / (near - far)], [0, 0, -1, 0]],
        dtype=np.float32,
    )


def look_at(eye, target):
    forward = target - eye
    forward /= np.linalg.norm(forward)
    right = np.cross(forward, [0, 1, 0])
    right /= np.linalg.norm(right)
    up = np.cross(right, forward)
    view = np.eye(4, dtype=np.float32)
    view[0, :3], view[1, :3], view[2, :3] = right, up, -forward
    view[:3, 3] = -view[:3, :3] @ eye
    return view


def render(glb_path, out_path, elevation=35, azimuth=0, size=(1100, 760)):
    scene = trimesh.load(glb_path)
    ctx = moderngl.create_context(standalone=True)
    program = ctx.program(vertex_shader=VERTEX, fragment_shader=FRAGMENT)
    fbo = ctx.framebuffer(ctx.renderbuffer(size), ctx.depth_renderbuffer(size))
    fbo.use()
    ctx.enable(moderngl.DEPTH_TEST)
    ctx.clear(0.12, 0.13, 0.15, 1.0)

    el, az = np.radians(elevation), np.radians(azimuth)
    eye = 3.0 * np.array([np.cos(el) * np.sin(az), np.sin(el), np.cos(el) * np.cos(az)], dtype=np.float32)
    mvp = perspective(35, size[0] / size[1], 0.1, 20) @ look_at(eye, np.array([0, 0.05, 0], dtype=np.float32))
    program["mvp"].write(mvp.T.astype("f4").tobytes())

    for geom in scene.dump():
        normals = geom.vertex_normals.astype("f4")
        material = getattr(geom.visual, "material", None)
        texture_image = getattr(material, "baseColorTexture", None)
        uv = getattr(geom.visual, "uv", None)
        if texture_image is not None and uv is not None:
            image = texture_image.convert("RGB").transpose(Image.FLIP_TOP_BOTTOM)
            texture = ctx.texture(image.size, 3, image.tobytes())
            texture.build_mipmaps()
            texture.filter = (moderngl.LINEAR_MIPMAP_LINEAR, moderngl.LINEAR)
            texture.use(0)
            program["use_tex"].value = True
            program["tex"].value = 0
            uvs = np.asarray(uv, dtype="f4")
        else:
            program["use_tex"].value = False
            factor = getattr(material, "baseColorFactor", None)
            rgba = np.array(factor if factor is not None else [200, 200, 200, 255], dtype=np.float32)
            program["base"].value = tuple(rgba / 255.0 if rgba.max() > 1 else rgba)
            uvs = np.zeros((len(geom.vertices), 2), "f4")

        data = np.hstack([geom.vertices.astype("f4"), normals, uvs]).astype("f4")
        vbo = ctx.buffer(data.tobytes())
        ibo = ctx.buffer(geom.faces.astype("i4").tobytes())
        vao = ctx.vertex_array(program, [(vbo, "3f 3f 2f", "position", "normal", "uv")], ibo)
        vao.render()

    image = Image.frombytes("RGB", size, fbo.read(), "raw", "RGB", 0, -1)
    image.save(out_path)


if __name__ == "__main__":
    glb, out = sys.argv[1], sys.argv[2]
    elevation = float(sys.argv[3]) if len(sys.argv) > 3 else 35
    azimuth = float(sys.argv[4]) if len(sys.argv) > 4 else 0
    render(glb, out, elevation, azimuth)
