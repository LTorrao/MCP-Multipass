# Copyright contributors to the MCP Multipass project (Apache 2.0).
"""Verify the Aria Blake character assets and showcase character wiring.

Run with:

    UnrealEditor-Cmd.exe <uproject> -run=pythonscript ^
      -script="<this file>" -unattended -nosplash -stdout -AllowCommandletRendering

Logs `ARIA VERIFY PASS` when every check succeeds, otherwise logs each failure
and exits non-zero.
"""

import unreal

ROOT = "/Game/AriaBlake"
MESH_PATH = f"{ROOT}/Meshes/SKM_Ariablake"
SKELETON_PATH = f"{ROOT}/Meshes/SK_AriaBlake_unreal_Skeleton"
ABP_PATH = f"{ROOT}/Animation/ABP_Ariablake"
ANIMATIONS = ["AS_MF_Idle", "AS_MF_Walk_Fwd", "AS_MF_Run_Fwd", "AS_MM_Jump"]

failures = []
ea = unreal.EditorAssetLibrary


def check(condition, message):
    if not condition:
        failures.append(message)
        unreal.log_warning(f"ARIA VERIFY FAIL: {message}")


def asset_path(asset):
    return asset.get_path_name().split(".")[0] if asset else None


mesh = ea.load_asset(MESH_PATH)
check(mesh is not None, f"missing skeletal mesh {MESH_PATH}")
skeleton = mesh.get_editor_property("skeleton") if mesh else None
check(asset_path(skeleton) == SKELETON_PATH,
      f"mesh skeleton = {asset_path(skeleton)}, expected {SKELETON_PATH}")

if mesh is not None:
    bounds = mesh.get_bounds()
    height = bounds.box_extent.z * 2.0
    width = bounds.box_extent.x * 2.0
    check(170.0 <= height <= 200.0, f"SKM_Ariablake height {height:.1f} cm, expected ~191 cm")
    check(90.0 <= width <= 150.0, f"SKM_Ariablake rest-pose width {width:.1f} cm, expected ~126 cm")
    materials = mesh.get_editor_property("materials")
    check(len(materials) == 30, f"SKM_Ariablake has {len(materials)} material slots, expected 30")
    for index, material in enumerate(materials):
        interface = material.material_interface
        path = asset_path(interface)
        check(interface is not None and path is not None and path.startswith(f"{ROOT}/Materials/"),
              f"slot {index} ({material.material_slot_name}) material = {path}")

for name in ANIMATIONS:
    anim_path = f"{ROOT}/Animation/{name}"
    anim = ea.load_asset(anim_path)
    check(anim is not None, f"missing animation {anim_path}")
    if anim is not None:
        anim_skeleton = anim.get_editor_property("skeleton")
        check(asset_path(anim_skeleton) == SKELETON_PATH,
              f"{name} skeleton {asset_path(anim_skeleton)}, expected {SKELETON_PATH}")

abp = ea.load_asset(ABP_PATH)
check(abp is not None, f"missing animation blueprint {ABP_PATH}")
abp_class = None
if abp is not None:
    target_skeleton = abp.get_editor_property("target_skeleton")
    check(asset_path(target_skeleton) == SKELETON_PATH,
          f"ABP_Ariablake target skeleton {asset_path(target_skeleton)}, expected {SKELETON_PATH}")
    abp_class = abp.generated_class()
    check(abp_class is not None, "ABP_Ariablake has no generated class")

# Every Aria asset (meshes, materials, textures, anims, rigs, map) must load.
registry = unreal.AssetRegistryHelpers.get_asset_registry()
assets = registry.get_assets_by_path(ROOT, recursive=True)
check(len(assets) > 400, f"only {len(assets)} assets under {ROOT}")
bad = []
for asset_data in assets:
    package = str(asset_data.package_name)
    if ea.load_asset(package) is None:
        bad.append(package)
check(not bad, f"{len(bad)} Aria assets failed to load: {bad[:10]}")

# Showcase character default object: Aria mesh, single-node Aria sequences, no Quinn overrides.
character_class = unreal.load_class(None, "/Script/UnrealSample.McpShowcaseCharacter")
check(character_class is not None, "missing /Script/UnrealSample.McpShowcaseCharacter")
if character_class is not None:
    cdo = unreal.get_default_object(character_class)
    mesh_component = cdo.get_editor_property("mesh")
    skeletal_mesh = mesh_component.get_editor_property("skeletal_mesh_asset")
    check(asset_path(skeletal_mesh) == MESH_PATH,
          f"character mesh = {asset_path(skeletal_mesh)}, expected SKM_Ariablake")
    anim_mode = mesh_component.get_editor_property("animation_mode")
    check(anim_mode == unreal.AnimationMode.ANIMATION_SINGLE_NODE,
          f"character animation mode = {anim_mode}, expected AnimationSingleNode")
    for prop_name, anim_name in (
            ("idle_animation", "AS_MF_Idle"), ("walk_animation", "AS_MF_Walk_Fwd"),
            ("run_animation", "AS_MF_Run_Fwd"), ("jump_animation", "AS_MM_Jump")):
        anim = cdo.get_editor_property(prop_name)
        check(asset_path(anim) == f"{ROOT}/Animation/{anim_name}",
              f"character {prop_name} = {asset_path(anim)}, expected {anim_name}")
    overrides = mesh_component.get_editor_property("override_materials")
    for index, override in enumerate(overrides):
        path = asset_path(override)
        check(path is None or "Quinn" not in path,
              f"character override material {index} still references Quinn: {path}")

if failures:
    unreal.log_warning(f"ARIA VERIFY FAIL: {len(failures)} check(s) failed")
    raise SystemExit(1)

unreal.log_warning("ARIA VERIFY PASS")
