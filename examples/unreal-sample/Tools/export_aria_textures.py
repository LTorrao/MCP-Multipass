# Copyright contributors to the MCP Multipass project (Apache 2.0).
"""Export the Aria Blake hair and shirt diffuse textures to PNG (Unreal Editor Python).

Run with:

    UnrealEditor-Cmd.exe <uproject> -run=pythonscript ^
      -script="<this file>" -unattended -nosplash -stdout

Writes the hair diffuse atlases and `T_Shirt_Diffuse.png` into
`<this dir>/source-textures/` (override with the `ARIA_TEXTURE_DIR` environment
variable). Feed the directory to recolor_aria.py.
"""

import os
from pathlib import Path

import unreal

OUT_DIR = Path(os.environ.get("ARIA_TEXTURE_DIR", str(Path(__file__).resolve().parent / "source-textures")))
OUT_DIR.mkdir(parents=True, exist_ok=True)

TEXTURES = {
    "/Game/AriaBlake/Texture/Aria_Blake_fbm/T_Hair_Transparency_0_Diffuse": "T_Hair_Transparency_0_Diffuse.png",
    "/Game/AriaBlake/Texture/Aria_Blake_fbm/T_Hair_Transparency_1_Diffuse": "T_Hair_Transparency_1_Diffuse.png",
    "/Game/AriaBlake/Texture/Aria_Blake_fbm/T_Hair_Transparency_2_Diffuse": "T_Hair_Transparency_2_Diffuse.png",
    "/Game/AriaBlake/Texture/Aria_Blake_fbm/T_Hair_Transparency_Diffuse": "T_Hair_Transparency_Diffuse.png",
    "/Game/AriaBlake/Texture/Aria_Blake_fbm/T_Shirt_Diffuse": "T_Shirt_Diffuse.png",
}

for asset_path, file_name in TEXTURES.items():
    texture = unreal.EditorAssetLibrary.load_asset(asset_path)
    if texture is None:
        raise RuntimeError(f"Missing texture asset: {asset_path}")
    task = unreal.AssetExportTask()
    task.set_editor_property("object", texture)
    task.set_editor_property("exporter", unreal.TextureExporterPNG())
    task.set_editor_property("filename", str(OUT_DIR / file_name).replace("\\", "/"))
    task.set_editor_property("automated", True)
    if not unreal.Exporter.run_asset_export_task(task):
        raise RuntimeError(f"Failed to export {asset_path}")
    unreal.log_warning(f"ARIA EXPORT: {asset_path} -> {file_name}")

unreal.log_warning("ARIA EXPORT: done")
