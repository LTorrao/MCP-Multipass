# Copyright contributors to the MCP Multipass project (Apache 2.0).
"""Verify the Quinn judge assets and the showcase character wiring.

Run with:

    UnrealEditor-Cmd.exe <uproject> -run=pythonscript ^
      -script="<this file>" -unattended -nosplash -stdout

Logs `QUINN VERIFY PASS` when every check succeeds, otherwise logs each failure
and exits non-zero.
"""

import unreal

failures = []
editor_assets = unreal.EditorAssetLibrary
mel = unreal.MaterialEditingLibrary

TEXTURE_DEST = "/Game/Characters/Mannequins/Textures/Quinn"
MATERIAL_DEST = "/Game/Characters/Mannequins/Materials/Quinn"


def check(condition, message):
    if not condition:
        failures.append(message)
        unreal.log_warning(f"QUINN VERIFY FAIL: {message}")


def asset_path(asset):
    return asset.get_path_name().split(".")[0] if asset else None


# Textures: exist, 1024x1024 (<= 2K).
for name in ("T_Quinn_Judge_01_D", "T_Quinn_Judge_02_D"):
    texture = editor_assets.load_asset(f"{TEXTURE_DEST}/{name}")
    check(texture is not None, f"missing texture {name}")
    if texture is not None:
        size_x = texture.get_editor_property("blueprint_get_size_x") if False else texture.blueprint_get_size_x()
        size_y = texture.blueprint_get_size_y()
        check(size_x == 1024 and size_y == 1024, f"{name} size {size_x}x{size_y}, expected 1024x1024")

# Material instances: parent, diffuse override, inherited normal/MRA, white Paint Tint.
expected = [
    ("MI_Quinn_Judge_01", "MI_Quinn_01", "T_Quinn_Judge_01_D", "T_Quinn_01_N", "T_Quinn_01_MRA"),
    ("MI_Quinn_Judge_02", "MI_Quinn_02", "T_Quinn_Judge_02_D", "T_Quinn_02_N", "T_Quinn_02_MRA"),
]
for instance_name, parent_name, diffuse_name, normal_name, mra_name in expected:
    instance = editor_assets.load_asset(f"{MATERIAL_DEST}/{instance_name}")
    check(instance is not None, f"missing material instance {instance_name}")
    if instance is None:
        continue
    parent = instance.get_editor_property("parent")
    check(asset_path(parent) == f"{MATERIAL_DEST}/{parent_name}",
          f"{instance_name} parent {asset_path(parent)}, expected {parent_name}")
    for param, expected_name in (("Base Texture", diffuse_name), ("BNormal", normal_name), ("MRA", mra_name)):
        value = mel.get_material_instance_texture_parameter_value(instance, param)
        check(asset_path(value) == f"{TEXTURE_DEST}/{expected_name}",
              f"{instance_name} {param} = {asset_path(value)}, expected {expected_name}")
    tint = mel.get_material_instance_vector_parameter_value(instance, "Paint Tint")
    check(abs(tint.r - 1.0) < 1e-3 and abs(tint.g - 1.0) < 1e-3 and abs(tint.b - 1.0) < 1e-3,
          f"{instance_name} Paint Tint = ({tint.r}, {tint.g}, {tint.b}), expected white")

# Showcase character default object: Quinn mesh, both judge material slots, ABP_Unarmed.
character_class = unreal.load_class(None, "/Script/UnrealSample.McpShowcaseCharacter")
check(character_class is not None, "missing /Script/UnrealSample.McpShowcaseCharacter")
if character_class is not None:
    cdo = unreal.get_default_object(character_class)
    mesh_component = cdo.get_editor_property("mesh")
    skeletal_mesh = mesh_component.get_editor_property("skeletal_mesh_asset")
    check(asset_path(skeletal_mesh) == "/Game/Characters/Mannequins/Meshes/SKM_Quinn_Simple",
          f"character mesh = {asset_path(skeletal_mesh)}, expected SKM_Quinn_Simple")
    slot0 = mesh_component.get_material(0)
    slot1 = mesh_component.get_material(1)
    check(asset_path(slot0) == f"{MATERIAL_DEST}/MI_Quinn_Judge_01",
          f"character slot 0 = {asset_path(slot0)}, expected MI_Quinn_Judge_01")
    check(asset_path(slot1) == f"{MATERIAL_DEST}/MI_Quinn_Judge_02",
          f"character slot 1 = {asset_path(slot1)}, expected MI_Quinn_Judge_02")
    anim_class = mesh_component.get_editor_property("anim_class")
    check(anim_class is not None and "ABP_Unarmed" in anim_class.get_path_name(),
          f"character anim class = {anim_class.get_path_name() if anim_class else None}, expected ABP_Unarmed")

if failures:
    unreal.log_warning(f"QUINN VERIFY FAIL: {len(failures)} check(s) failed")
    raise SystemExit(1)

unreal.log_warning("QUINN VERIFY PASS")
