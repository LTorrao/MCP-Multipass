# Copyright contributors to the MCP Multipass project (Apache 2.0).
"""Recolor the Quinn mannequin diffuse textures into the "judge" outfit.

Turns the neutral Quinn mannequin into a woman with orange hair, a white
t-shirt, grey trousers and white/grey trainers, without any downloaded or
heavy character asset: the original diffuse atlases are recolored in place,
preserving their baked ambient occlusion and shading detail.

Pipeline (see Tools/README.md):

1. Export the source diffuse textures to PNG with UnrealEditor-Cmd:

       UnrealEditor-Cmd.exe <uproject> -run=pythonscript ^
         -script="X:/MCP-Multipass/examples/unreal-sample/Tools/export_quinn_textures.py" ^
         -unattended -nosplash -stdout

2. Run this script (requires Pillow + numpy):

       python recolor_quinn.py --source-dir <export dir> [--out-dir <dir>]

3. Import the recolored PNGs and create the material instances with
   UnrealEditor-Cmd (-run=pythonscript -script=".../import_quinn_judge.py").

Region masks (`quinn_regions_01.png` / `quinn_regions_02.png`) map each texture
pixel to a body region. They were generated from the `SKM_Quinn_Simple` UV/3D
geometry (UV-island rasterization of an FBX export):

    0 unused/background    1 hair        2 skin
    3 t-shirt              4 trousers    5 shoe upper
    6 shoe sole            7 shoe midsole accent

Colors are applied luminance-preserving: each pixel keeps its original shading
factor (luminance divided by the region's median luminance on the source
export), multiplied by the target color, so seams, AO and details survive.
"""

import argparse
from pathlib import Path

import numpy as np
from PIL import Image

TARGETS = {
    1: (232, 125, 35),   # hair: orange
    2: (224, 176, 146),  # skin: natural warm light tone
    3: (240, 240, 236),  # t-shirt: white
    4: (125, 127, 131),  # trousers: grey
    5: (233, 233, 229),  # shoe upper: white trainer
    6: (66, 68, 72),     # shoe sole: dark grey
    7: (148, 150, 155),  # shoe midsole accent: mid grey
}

# Median source luminance per region, measured on the reference export of
# T_Quinn_01_D / T_Quinn_02_D (the padded masks include painted-over
# background, so the medians are taken from the unpadded rasterization).
SOURCE_LUMINANCE_MEDIAN = {
    "T_Quinn_01_D": {1: 0.829, 2: 0.819, 3: 0.833, 4: 0.833, 5: 0.823, 6: 0.362, 7: 0.829},
    "T_Quinn_02_D": {2: 0.794, 3: 0.833},
}

# (source texture, region mask) -> output texture name.
JOBS = [
    ("T_Quinn_01_D", "quinn_regions_01.png", "T_Quinn_Judge_01_D"),
    ("T_Quinn_02_D", "quinn_regions_02.png", "T_Quinn_Judge_02_D"),
]


def recolor(source: np.ndarray, labels: np.ndarray, source_name: str) -> np.ndarray:
    luminance = 0.299 * source[..., 0] + 0.587 * source[..., 1] + 0.114 * source[..., 2]
    out = source.copy()
    for region, target in TARGETS.items():
        mask = labels == region
        if not mask.any():
            continue
        ref = SOURCE_LUMINANCE_MEDIAN[source_name].get(region)
        if ref is None:
            ref = float(np.median(luminance[mask]))
        target_norm = np.array(target, dtype=np.float32) / 255.0
        # Cap the factor so the brightest channel of the target color does not
        # clip and shift the hue; keep shadows (factor < 1) intact.
        factor = np.clip(luminance[mask] / ref, 0.15, 1.0 / target_norm.max())[:, None]
        out[mask] = np.clip(target_norm[None, :] * factor, 0.0, 1.0)
    return out


def main() -> None:
    tools_dir = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", required=True,
                        help="Directory holding the exported T_Quinn_01_D.png / T_Quinn_02_D.png")
    parser.add_argument("--out-dir", default=str(tools_dir / "output"),
                        help="Output directory for T_Quinn_Judge_*.png (default: <tools>/output)")
    args = parser.parse_args()

    source_dir = Path(args.source_dir)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    for source_name, mask_name, out_name in JOBS:
        source = np.asarray(Image.open(source_dir / f"{source_name}.png").convert("RGB"),
                            dtype=np.float32) / 255.0
        labels = np.asarray(Image.open(tools_dir / mask_name))
        if labels.shape != source.shape[:2]:
            raise SystemExit(f"{mask_name} shape {labels.shape} does not match {source_name} {source.shape[:2]}")
        out = recolor(source, labels, source_name)
        out_path = out_dir / f"{out_name}.png"
        Image.fromarray((out * 255.0).astype(np.uint8)).save(out_path)
        print(f"wrote {out_path}")


if __name__ == "__main__":
    main()
