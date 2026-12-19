# Copyright contributors to the MCP Multipass project (Apache 2.0).
"""Import the recolored Aria shirt texture and apply the orange hair dye.

Run with:

    UnrealEditor-Cmd.exe <uproject> -run=pythonscript ^
      -script="<this file>" -unattended -nosplash -stdout

Reads `T_Shirt_Diffuse.png` from `<this dir>/output/` (override with the
`ARIA_RECOLOR_PNG_DIR` environment variable; default output of
recolor_aria.py), overwrites `/Game/AriaBlake/Texture/Aria_Blake_fbm/T_Shirt_Diffuse`
while preserving the original texture import settings, and updates the hair
dye parameters on the five LWHQ hair material instances used by
`SKM_Ariablake`:

* Root Color: dark copper
* End Color: ginger/copper-orange
* Highlight A Color: light copper
* Highlight B Color: deep copper
* Root End Blend Mode: 0 (lerp), so the dye color is not multiplied into the
  dark source diffuse

The hair diffuse, normal and ORM maps are left untouched: the material's
`Activate Hair Color` path derives the final hair color from these dye
parameters while preserving strand luminance, root map and opacity detail.
"""

import os
from pathlib import Path

import unreal

TOOLS_DIR = Path(__file__).resolve().parent
PNG_DIR = Path(os.environ.get("ARIA_RECOLOR_PNG_DIR", str(TOOLS_DIR / "output")))
TEXTURE_PATH = "/Game/AriaBlake/Texture/Aria_Blake_fbm/T_Shirt_Diffuse"
MATERIAL_DIR = "/Game/AriaBlake/Materials/Aria_Blake"

HAIR_INSTANCES = [
    "MI_Hair_Transparency_0_LWHQ_Inst",
    "MI_Hair_Transparency_1_LWHQ_Inst",
    "MI_Hair_Transparency_2_LWHQ_Inst",
    "MI_Hair_Transparency_LWHQ_Inst",
    "MI_BabyHair_Transparency_LWHQ_Inst",
]

# sRGB palette; converted to linear for Unreal material vector parameters.
ROOT_SRGB = (184, 90, 24)        # #B85A18 dark copper roots
END_SRGB = (224, 123, 42)        # #E07B2A ginger/copper-orange lengths
HIGHLIGHT_A_SRGB = (238, 154, 74)  # #EE9A4A light copper highlight
HIGHLIGHT_B_SRGB = (154, 69, 20)   # #9A4514 deep copper lowlight

COPY_PROPERTIES = ["srgb", "compression_settings", "lod_group", "mip_gen_settings",
                   "filter", "address_x", "address_y"]


def srgb_to_linear(channel: int) -> float:
    value = channel / 255.0
    if value <= 0.04045:
        return value / 12.92
    return ((value + 0.055) / 1.055) ** 2.4


def linear_color(srgb) -> unreal.LinearColor:
    return unreal.LinearColor(srgb_to_linear(srgb[0]), srgb_to_linear(srgb[1]),
                              srgb_to_linear(srgb[2]), 1.0)


asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
editor_assets = unreal.EditorAssetLibrary
mel = unreal.MaterialEditingLibrary

png_path = PNG_DIR / "T_Shirt_Diffuse.png"
if not png_path.exists():
    raise RuntimeError(f"Missing recolored shirt texture: {png_path}")

original = editor_assets.load_asset(TEXTURE_PATH)
if original is None:
    raise RuntimeError(f"Missing source texture: {TEXTURE_PATH}")
saved_properties = {}
for prop in COPY_PROPERTIES:
    try:
        saved_properties[prop] = original.get_editor_property(prop)
    except Exception as error:
        unreal.log_warning(f"ARIA IMPORT: could not read {prop}: {error}")

task = unreal.AssetImportTask()
task.set_editor_property("filename", str(png_path).replace("\\", "/"))
task.set_editor_property("destination_path", TEXTURE_PATH.rsplit("/", 1)[0])
task.set_editor_property("destination_name", TEXTURE_PATH.rsplit("/", 1)[1])
task.set_editor_property("replace_existing", True)
task.set_editor_property("automated", True)
task.set_editor_property("save", True)
asset_tools.import_asset_tasks([task])

texture = editor_assets.load_asset(TEXTURE_PATH)
if texture is None:
    raise RuntimeError(f"Import failed: {TEXTURE_PATH}")
for prop, value in saved_properties.items():
    try:
        texture.set_editor_property(prop, value)
    except Exception as error:
        unreal.log_warning(f"ARIA IMPORT: skipped {prop}: {error}")
editor_assets.save_asset(TEXTURE_PATH, only_if_is_dirty=False)
unreal.log_warning(f"ARIA IMPORT: texture {TEXTURE_PATH} <- {png_path}")

hair_colors = {
    "Root Color": linear_color(ROOT_SRGB),
    "End Color": linear_color(END_SRGB),
    "Highlight A Color": linear_color(HIGHLIGHT_A_SRGB),
    "Highlight B Color": linear_color(HIGHLIGHT_B_SRGB),
}
for instance_name in HAIR_INSTANCES:
    instance_path = f"{MATERIAL_DIR}/{instance_name}"
    instance = editor_assets.load_asset(instance_path)
    if instance is None:
        raise RuntimeError(f"Missing hair material instance: {instance_path}")
    for parameter, value in hair_colors.items():
        mel.set_material_instance_vector_parameter_value(instance, parameter, value)
    mel.set_material_instance_scalar_parameter_value(instance, "Root End Blend Mode", 0.0)
    editor_assets.save_asset(instance_path, only_if_is_dirty=False)
    unreal.log_warning(f"ARIA IMPORT: hair dye updated on {instance_path}")

unreal.log_warning("ARIA IMPORT: done")
