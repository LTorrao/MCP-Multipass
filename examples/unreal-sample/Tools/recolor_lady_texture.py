# Copyright contributors to the MCP Multipass project (Apache 2.0).
"""Luminance-preserving texture recolor for the Grab3D "Business Woman" Lady.

Run with Python + Pillow + numpy after `export_lady_character.py` wrote
`lady-build/geom.npz` and after extracting the source base color / normal maps
from the raw FBX into `--source-dir`:

    python recolor_lady_texture.py --geom lady-build/geom.npz --source-dir <raw-textures> --out lady-build

Source files expected in `--source-dir`:
  business-woman-rigged_basecolor.png
  business-woman-rigged_normal.png

Outputs in `--out`: `T_Lady_BaseColor.jpg` (1024²) and `T_Lady_Normal.jpg` (1024²).
Regions are classified per triangle from the original geometry and texture color:
hair (z > 1.5, dark), skin (kept), top/jacket+blouse (z 0.95..1.5), trousers
(z 0.3..0.95, |x| < 0.25), trainer upper (z <= 0.3) and dark sole (z <= 0.045).
"""

import argparse
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

TARGETS = {
    1: (0xD9, 0x5B, 0x12),  # orange bob hair
    2: (0xF2, 0xF2, 0xF2),  # white top
    3: (0x6E, 0x73, 0x78),  # grey trousers
    4: (0xEC, 0xEC, 0xEC),  # trainer upper
    5: (0x3B, 0x3E, 0x43),  # dark sole
}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--geom", required=True)
    parser.add_argument("--source-dir", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    outdir = Path(args.out)
    outdir.mkdir(parents=True, exist_ok=True)

    data = np.load(args.geom)
    tri_pos, tri_uv = data["tri_pos"], data["tri_uv"]
    source = Path(args.source_dir)
    base = Image.open(source / "business-woman-rigged_basecolor.png").convert("RGB")
    normal = Image.open(source / "business-woman-rigged_normal.png").convert("RGB")
    tex = np.asarray(base, dtype=np.float32) / 255.0
    h, w, _ = tex.shape

    c = tri_pos.mean(axis=1)
    uv = tri_uv.mean(axis=1)
    px = np.clip((uv[:, 0] * w).astype(int), 0, w - 1)
    py = np.clip(((1 - uv[:, 1]) * h).astype(int), 0, h - 1)
    col = tex[py, px]
    lum = 0.299 * col[:, 0] + 0.587 * col[:, 1] + 0.114 * col[:, 2]
    z = c[:, 2]
    x = np.abs(c[:, 0])
    r, g, b = col[:, 0], col[:, 1], col[:, 2]
    skin = (r > 0.35) & (r > g * 1.15) & (g > b * 0.9) & (r - b > 0.08) & (lum < 0.8)

    reg = np.zeros(len(tri_pos), dtype=np.uint8)
    reg[(z > 1.5) & (lum < 0.55)] = 1
    reg[(z > 0.95) & (z <= 1.5) & (~skin)] = 2
    reg[(z > 0.3) & (z <= 0.95) & (x >= 0.25) & (~skin)] = 2
    reg[(z > 0.3) & (z <= 0.95) & (x < 0.25) & (~skin)] = 3
    reg[z <= 0.3] = 4
    reg[z <= 0.045] = 5
    reg[skin] = 0

    label = Image.new("L", (w, h), 0)
    draw = ImageDraw.Draw(label)
    for i in range(len(tri_uv)):
        rid = int(reg[i])
        if rid == 0:
            continue
        pts = [(float(u) * w, float(1 - v) * h) for u, v in tri_uv[i]]
        draw.polygon(pts, fill=rid)
    label_np = np.asarray(label)

    orig_lum = 0.299 * tex[:, :, 0] + 0.587 * tex[:, :, 1] + 0.114 * tex[:, :, 2]
    out = tex.copy()
    for rid, rgb in TARGETS.items():
        mask = label_np == rid
        if not mask.any():
            continue
        target = np.asarray(rgb, dtype=np.float32) / 255.0
        mean_l = max(float(orig_lum[mask].mean()), 1e-3)
        scale = np.clip(orig_lum[mask] / mean_l, 0.25, 2.2)
        for ch in range(3):
            out[:, :, ch][mask] = np.clip(target[ch] * scale, 0.0, 1.0)

    recolored = Image.fromarray((out * 255.0 + 0.5).astype(np.uint8))
    recolored.resize((1024, 1024), Image.LANCZOS).save(
        outdir / "T_Lady_BaseColor.jpg", quality=90, subsampling=1)
    normal.resize((1024, 1024), Image.LANCZOS).save(
        outdir / "T_Lady_Normal.jpg", quality=92, subsampling=0)
    print("WROTE", outdir / "T_Lady_BaseColor.jpg", outdir / "T_Lady_Normal.jpg")


if __name__ == "__main__":
    main()
