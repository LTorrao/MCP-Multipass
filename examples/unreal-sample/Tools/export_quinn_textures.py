# Copyright contributors to the MCP Multipass project (Apache 2.0).
"""Export the stock Quinn diffuse textures to PNG (Unreal Editor Python).

Run with:

    UnrealEditor-Cmd.exe <uproject> -run=pythonscript ^
      -script="<this file>" -unattended -nosplash -stdout

Writes T_Quinn_01_D.png and T_Quinn_02_D.png into `<this dir>/source-textures/`.
Feed that directory to recolor_quinn.py.
"""

from pathlib import Path

import unreal

OUT_DIR = Path(__file__).resolve().parent / "source-textures"
OUT_DIR.mkdir(parents=True, exist_ok=True)

TEXTURES = {
    "/Game/Characters/Mannequins/Textures/Quinn/T_Quinn_01_D": "T_Quinn_01_D.png",
    "/Game/Characters/Mannequins/Textures/Quinn/T_Quinn_02_D": "T_Quinn_02_D.png",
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
    unreal.log_warning(f"QUINN EXPORT: {asset_path} -> {file_name}")

unreal.log_warning("QUINN EXPORT: done")
