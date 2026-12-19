# Copyright contributors to the MCP Multipass project (Apache 2.0).
"""Recolor the Aria Blake shirt diffuse texture to white.

Hair is recolored through the hair material instances' dye parameters
(`import_aria_recolor.py`); only the shirt needs a texture edit because its
material has no white-enough dye/tint path (the source diffuse is a dark
purple-grey atlas).

Pipeline (see Tools/README.md):

1. Export the Aria textures to PNG with UnrealEditor-Cmd:

       UnrealEditor-Cmd.exe <uproject> -run=pythonscript ^
         -script="<this file's folder>/export_aria_textures.py" ^
         -unattended -nosplash -stdout

2. Run this script (requires Pillow + numpy):

       python recolor_aria.py --source-dir <export dir> [--out-dir <dir>]

3. Import the recolored shirt PNG and update the hair material instances with
   UnrealEditor-Cmd (-run=pythonscript -script=".../import_aria_recolor.py").

The shirt atlas is recolored luminance-preservingly: each pixel keeps its
shading ratio relative to the source 90th-percentile luminance (a gentle gamma
lifts the dark purple base into the white range without flattening folds), and
the output is capped below 255 so no highlight channel clips. Alpha is kept
unchanged.
"""

import argparse
from pathlib import Path

import numpy as np
from PIL import Image

# Target shirt color: near-white with a slight warm tint.
SHIRT_TARGET = (250, 250, 247)
# Source 90th-percentile luminance of the exported T_Shirt_Diffuse.png.
SHIRT_SOURCE_LUMINANCE_P90 = 0.1716
SHIRT_GAMMA = 0.6
# Hard ceiling below 255 to prove highlights are not clipped.
SHIRT_MAX_OUTPUT = 0.985


def recolor_shirt(source: np.ndarray) -> np.ndarray:
    """Recolor an RGB float image (0..1) to white, preserving shading."""
    luminance = 0.299 * source[..., 0] + 0.587 * source[..., 1] + 0.114 * source[..., 2]
    target = np.array(SHIRT_TARGET, dtype=np.float32) / 255.0
    ratio = np.clip(luminance / SHIRT_SOURCE_LUMINANCE_P90, 0.0, None)
    factor = np.power(ratio, SHIRT_GAMMA)
    max_factor = SHIRT_MAX_OUTPUT / float(target.max())
    factor = np.clip(factor, 0.15, max_factor)[..., None]
    return np.clip(target[None, None, :] * factor, 0.0, SHIRT_MAX_OUTPUT)


def main() -> None:
    tools_dir = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", required=True,
                        help="Directory holding the exported T_Shirt_Diffuse.png")
    parser.add_argument("--out-dir", default=str(tools_dir / "output"),
                        help="Output directory for T_Shirt_Diffuse.png (default: <tools>/output)")
    args = parser.parse_args()

    source_dir = Path(args.source_dir)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    image = Image.open(source_dir / "T_Shirt_Diffuse.png").convert("RGBA")
    rgba = np.asarray(image, dtype=np.float32) / 255.0
    out_rgb = recolor_shirt(rgba[..., :3])
    out = np.concatenate([out_rgb, rgba[..., 3:4]], axis=-1)
    out_u8 = (out * 255.0 + 0.5).astype(np.uint8)
    out_path = out_dir / "T_Shirt_Diffuse.png"
    Image.fromarray(out_u8).save(out_path)

    lum = 0.299 * out_rgb[..., 0] + 0.587 * out_rgb[..., 1] + 0.114 * out_rgb[..., 2]
    print(f"wrote {out_path}")
    print(f"  source luminance p50={float(np.median(0.299 * rgba[..., 0] + 0.587 * rgba[..., 1] + 0.114 * rgba[..., 2])):.4f}")
    print(f"  output luminance min/median/p90/max={lum.min():.4f}/{float(np.median(lum)):.4f}/"
          f"{float(np.percentile(lum, 90)):.4f}/{lum.max():.4f}")
    print(f"  output RGB max={int(out_u8[..., :3].max())} clipped_255_fraction={float((out_u8[..., :3] == 255).mean()):.6f}")


if __name__ == "__main__":
    main()
