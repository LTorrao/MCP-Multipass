# Copyright contributors to the MCP Multipass project (Apache 2.0).
"""Verify the Lady character assets and the showcase character wiring.

Run with:

    UnrealEditor-Cmd.exe <uproject> -run=pythonscript ^
      -script="<this file>" -unattended -nosplash -stdout

Logs `LADY VERIFY PASS` when every check succeeds, otherwise logs each failure
and exits non-zero.
"""

import unreal

DEST = "/Game/Characters/Lady"
MESH_PATH = f"{DEST}/SK_Lady"
MATERIAL_PATH = f"{DEST}/M_Lady_Base"
BASECOLOR_PATH = f"{DEST}/T_Lady_BaseColor"
NORMAL_PATH = f"{DEST}/T_Lady_Normal"
ANIMS = ["Idle", "Walk", "Run", "Jump"]

failures = []
editor_assets = unreal.EditorAssetLibrary
mel = unreal.MaterialEditingLibrary


def check(condition, message):
    if not condition:
        failures.append(message)
        unreal.log_warning(f"LADY VERIFY FAIL: {message}")


def asset_path(asset):
    return asset.get_path_name().split(".")[0] if asset else None


mesh = editor_assets.load_asset(MESH_PATH)
check(mesh is not None, f"missing skeletal mesh {MESH_PATH}")
skeleton = mesh.get_editor_property("skeleton") if mesh else None
check(skeleton is not None, "SK_Lady has no skeleton")

if mesh is not None:
    bounds = mesh.get_bounds()
    height = bounds.box_extent.z * 2.0
    width = bounds.box_extent.x * 2.0
    check(165.0 <= height <= 180.0, f"SK_Lady height {height:.1f} cm, expected ~170 cm")
    check(80.0 <= width <= 130.0, f"SK_Lady rest-pose width {width:.1f} cm, expected ~97 cm")

    materials = mesh.get_editor_property("materials")
    check(len(materials) >= 1, "SK_Lady has no material slots")
    for index, material in enumerate(materials):
        actual = asset_path(material.material_interface)
        check(actual == MATERIAL_PATH,
              f"SK_Lady slot {index} ({material.material_slot_name}) = {actual}, expected {MATERIAL_PATH}")

basecolor = editor_assets.load_asset(BASECOLOR_PATH)
check(basecolor is not None, f"missing base color texture {BASECOLOR_PATH}")
normal = editor_assets.load_asset(NORMAL_PATH)
check(normal is not None, f"missing normal texture {NORMAL_PATH}")
if basecolor is not None:
    check(basecolor.get_editor_property("srgb") is True, "T_Lady_BaseColor should be sRGB")
if normal is not None:
    check(normal.get_editor_property("srgb") is False, "T_Lady_Normal should be linear")
    check(normal.get_editor_property("compression_settings") == unreal.TextureCompressionSettings.TC_NORMALMAP,
          "T_Lady_Normal should use normal-map compression")

master = editor_assets.load_asset(MATERIAL_PATH)
check(master is not None, f"missing material {MATERIAL_PATH}")
if master is not None and hasattr(mel, "get_material_property_input_node"):
    base_node = mel.get_material_property_input_node(master, unreal.MaterialProperty.MP_BASE_COLOR)
    normal_node = mel.get_material_property_input_node(master, unreal.MaterialProperty.MP_NORMAL)
    if base_node is not None:
        check(asset_path(base_node.get_editor_property("texture")) == BASECOLOR_PATH,
              "M_Lady_Base base color is not wired to T_Lady_BaseColor")
    else:
        check(False, "M_Lady_Base has no base color expression")
    if normal_node is not None:
        check(asset_path(normal_node.get_editor_property("texture")) == NORMAL_PATH,
              "M_Lady_Base normal is not wired to T_Lady_Normal")
    else:
        check(False, "M_Lady_Base has no normal expression")

for name in ANIMS:
    anim_path = f"{DEST}/A_Lady_{name}"
    anim = editor_assets.load_asset(anim_path)
    check(anim is not None, f"missing animation {anim_path}")
    if anim is None:
        continue
    anim_skeleton = anim.get_editor_property("skeleton")
    check(asset_path(anim_skeleton) == asset_path(skeleton),
          f"A_Lady_{name} skeleton {asset_path(anim_skeleton)}, expected {asset_path(skeleton)}")
    length = anim.get_play_length()
    check(0.5 <= length <= 6.0, f"A_Lady_{name} length {length:.3f}s out of range")

# Showcase character default object: Lady mesh, textured material, single-node animation.
character_class = unreal.load_class(None, "/Script/UnrealSample.McpShowcaseCharacter")
check(character_class is not None, "missing /Script/UnrealSample.McpShowcaseCharacter")
if character_class is not None:
    cdo = unreal.get_default_object(character_class)
    mesh_component = cdo.get_editor_property("mesh")
    skeletal_mesh = mesh_component.get_editor_property("skeletal_mesh_asset")
    check(asset_path(skeletal_mesh) == MESH_PATH,
          f"character mesh = {asset_path(skeletal_mesh)}, expected SK_Lady")
    anim_mode = mesh_component.get_editor_property("animation_mode")
    check(anim_mode == unreal.AnimationMode.ANIMATION_SINGLE_NODE,
          f"character animation mode = {anim_mode}, expected AnimationSingleNode")
    for prop_name, anim_name in (
            ("idle_animation", "Idle"), ("walk_animation", "Walk"),
            ("run_animation", "Run"), ("jump_animation", "Jump")):
        anim = cdo.get_editor_property(prop_name)
        check(asset_path(anim) == f"{DEST}/A_Lady_{anim_name}",
              f"character {prop_name} = {asset_path(anim)}, expected A_Lady_{anim_name}")

if failures:
    unreal.log_warning(f"LADY VERIFY FAIL: {len(failures)} check(s) failed")
    raise SystemExit(1)

unreal.log_warning("LADY VERIFY PASS")
