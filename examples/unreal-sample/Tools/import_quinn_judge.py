# Copyright contributors to the MCP Multipass project (Apache 2.0).
"""Import the recolored Quinn judge textures and create the material instances.

Run with:

    UnrealEditor-Cmd.exe <uproject> -run=pythonscript ^
      -script="<this file>" -unattended -nosplash -stdout

Reads `T_Quinn_Judge_01_D.png` / `T_Quinn_Judge_02_D.png` from `<this dir>/output/`
(the default output of recolor_quinn.py), imports them into
`/Game/Characters/Mannequins/Textures/Quinn`, and creates:

* `MI_Quinn_Judge_01` (parent `MI_Quinn_01`): Base Texture -> T_Quinn_Judge_01_D,
  normal/MRA/BN inherited from `MI_Quinn_01`.
* `MI_Quinn_Judge_02` (parent `MI_Quinn_02`): Base Texture -> T_Quinn_Judge_02_D,
  normal/MRA inherited from `MI_Quinn_02`.

Both set `Paint Tint` to white so the mannequin's paint-sphere blend leaves the
recolored albedo unmodified.
"""

from pathlib import Path

import unreal

TOOLS_DIR = Path(__file__).resolve().parent
PNG_DIR = TOOLS_DIR / "output"
TEXTURE_DEST = "/Game/Characters/Mannequins/Textures/Quinn"
MATERIAL_DEST = "/Game/Characters/Mannequins/Materials/Quinn"

# (source PNG, imported texture name, original diffuse asset used as settings template)
IMPORTS = [
    ("T_Quinn_Judge_01_D.png", "T_Quinn_Judge_01_D", "T_Quinn_01_D"),
    ("T_Quinn_Judge_02_D.png", "T_Quinn_Judge_02_D", "T_Quinn_02_D"),
]

# (instance name, parent material instance, diffuse texture name)
INSTANCES = [
    ("MI_Quinn_Judge_01", "MI_Quinn_01", "T_Quinn_Judge_01_D"),
    ("MI_Quinn_Judge_02", "MI_Quinn_02", "T_Quinn_Judge_02_D"),
]

COPY_PROPERTIES = ["srgb", "compression_settings", "lod_group", "mip_gen_settings", "filter", "address_x", "address_y"]

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
editor_assets = unreal.EditorAssetLibrary
mel = unreal.MaterialEditingLibrary

for png_name, asset_name, template_name in IMPORTS:
    png_path = PNG_DIR / png_name
    if not png_path.exists():
        raise RuntimeError(f"Missing recolored texture: {png_path}")
    task = unreal.AssetImportTask()
    task.set_editor_property("filename", str(png_path).replace("\\", "/"))
    task.set_editor_property("destination_path", TEXTURE_DEST)
    task.set_editor_property("destination_name", asset_name)
    task.set_editor_property("replace_existing", True)
    task.set_editor_property("automated", True)
    task.set_editor_property("save", True)
    asset_tools.import_asset_tasks([task])

    texture_path = f"{TEXTURE_DEST}/{asset_name}"
    texture = editor_assets.load_asset(texture_path)
    if texture is None:
        raise RuntimeError(f"Import failed: {texture_path}")

    template = editor_assets.load_asset(f"{TEXTURE_DEST}/{template_name}")
    if template is not None:
        for prop in COPY_PROPERTIES:
            try:
                texture.set_editor_property(prop, template.get_editor_property(prop))
            except Exception as error:  # property may not exist on this engine version
                unreal.log_warning(f"QUINN IMPORT: skipped {prop} on {asset_name}: {error}")
    editor_assets.save_asset(texture_path, only_if_is_dirty=False)
    unreal.log_warning(f"QUINN IMPORT: texture {texture_path}")

for instance_name, parent_name, texture_name in INSTANCES:
    instance_path = f"{MATERIAL_DEST}/{instance_name}"
    parent = editor_assets.load_asset(f"{MATERIAL_DEST}/{parent_name}")
    if parent is None:
        raise RuntimeError(f"Missing parent material instance: {parent_name}")
    if editor_assets.does_asset_exist(instance_path):
        instance = editor_assets.load_asset(instance_path)
        instance.set_editor_property("parent", parent)
    else:
        asset_tools.create_asset(instance_name, MATERIAL_DEST, unreal.MaterialInstanceConstant,
                                 unreal.MaterialInstanceConstantFactoryNew())
        instance = editor_assets.load_asset(instance_path)
        if instance is None:
            raise RuntimeError(f"Failed to create material instance: {instance_path}")
        instance.set_editor_property("parent", parent)
    texture = editor_assets.load_asset(f"{TEXTURE_DEST}/{texture_name}")
    if texture is None:
        raise RuntimeError(f"Missing diffuse texture: {texture_name}")
    mel.set_material_instance_texture_parameter_value(instance, "Base Texture", texture)
    mel.set_material_instance_vector_parameter_value(instance, "Paint Tint", unreal.LinearColor(1.0, 1.0, 1.0, 1.0))
    editor_assets.save_asset(instance_path, only_if_is_dirty=False)
    unreal.log_warning(f"QUINN IMPORT: material instance {instance_path} (parent {parent_name}, base {texture_name})")

unreal.log_warning("QUINN IMPORT: done")
