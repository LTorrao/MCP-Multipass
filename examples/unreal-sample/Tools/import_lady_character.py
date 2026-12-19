# Copyright contributors to the MCP Multipass project (Apache 2.0).
"""Import the CC0 Grab3D "Business Woman" Lady character into Unreal.

Run with:

    UnrealEditor-Cmd.exe <uproject> -run=pythonscript ^
      -script="<this file>" -unattended -nosplash -stdout

Reads `SK_Lady.fbx`, `A_Lady_{Idle,Walk,Run,Jump}.fbx`,
`T_Lady_BaseColor.jpg` and `T_Lady_Normal.jpg` from `Tools/lady-build/` (the
default output of `export_lady_character.py` + the recolor step, or the
directory in `MCP_LADY_FBX_DIR`). Deletes the previous Lady assets and imports
into `/Game/Characters/Lady`:

* `SK_Lady` skeletal mesh + `SK_Lady_Skeleton` (Grab3D 24-bone skeleton,
  decimated to ~30k triangles, height ~170 cm with `import_uniform_scale = 1.0`),
* `A_Lady_Idle`, `A_Lady_Walk`, `A_Lady_Run`, `A_Lady_Jump` anim sequences,
* `T_Lady_BaseColor` and `T_Lady_Normal` textures (1K, luminance-preserving
  recolor: orange bob hair, white top, grey trousers, white trainers with dark
  soles; skin kept from the source texture),
* `M_Lady_Base` material (base color + normal + roughness) assigned to the mesh.
"""

import os
from pathlib import Path

import unreal

TOOLS_DIR = Path(__file__).resolve().parent
FBX_DIR = Path(os.environ.get("MCP_LADY_FBX_DIR", TOOLS_DIR / "lady-build"))
DEST = "/Game/Characters/Lady"
MESH_PATH = f"{DEST}/SK_Lady"
MATERIAL_PATH = f"{DEST}/M_Lady_Base"
BASECOLOR_PATH = f"{DEST}/T_Lady_BaseColor"
NORMAL_PATH = f"{DEST}/T_Lady_Normal"
ANIMS = ["Idle", "Walk", "Run", "Jump"]

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
editor_assets = unreal.EditorAssetLibrary
mel = unreal.MaterialEditingLibrary


def import_texture(filename, name, normal=False):
    source = FBX_DIR / filename
    if not source.exists():
        raise RuntimeError(f"Missing {source}; run the Lady export/recolor steps first")
    task = unreal.AssetImportTask()
    task.set_editor_property("filename", str(source).replace("\\", "/"))
    task.set_editor_property("destination_path", DEST)
    task.set_editor_property("destination_name", name)
    task.set_editor_property("replace_existing", True)
    task.set_editor_property("automated", True)
    task.set_editor_property("save", True)
    asset_tools.import_asset_tasks([task])
    asset_path = f"{DEST}/{name}"
    texture = editor_assets.load_asset(asset_path)
    if texture is None:
        raise RuntimeError(f"Failed to import texture {asset_path}")
    if normal:
        texture.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_NORMALMAP)
        texture.set_editor_property("srgb", False)
    else:
        texture.set_editor_property("srgb", True)
    editor_assets.save_asset(asset_path, only_if_is_dirty=False)
    unreal.log_warning(f"LADY IMPORT: texture {asset_path}")
    return texture


def import_skeletal_mesh():
    fbx = FBX_DIR / "SK_Lady.fbx"
    if not fbx.exists():
        raise RuntimeError(f"Missing {fbx}; run export_lady_character.py first")
    task = unreal.AssetImportTask()
    task.set_editor_property("filename", str(fbx).replace("\\", "/"))
    task.set_editor_property("destination_path", DEST)
    task.set_editor_property("destination_name", "SK_Lady")
    task.set_editor_property("replace_existing", True)
    task.set_editor_property("automated", True)
    task.set_editor_property("save", True)
    options = unreal.FbxImportUI()
    options.set_editor_property("import_mesh", True)
    options.set_editor_property("import_as_skeletal", True)
    options.set_editor_property("import_materials", False)
    options.set_editor_property("import_textures", False)
    options.set_editor_property("import_animations", False)
    options.set_editor_property("mesh_type_to_import", unreal.FBXImportType.FBXIT_SKELETAL_MESH)
    data = options.get_editor_property("skeletal_mesh_import_data")
    data.set_editor_property("convert_scene", True)
    data.set_editor_property("normal_import_method", unreal.FBXNormalImportMethod.FBXNIM_IMPORT_NORMALS)
    data.set_editor_property("import_morph_targets", False)
    data.set_editor_property("import_uniform_scale", 1.0)
    task.set_editor_property("options", options)
    asset_tools.import_asset_tasks([task])
    mesh = editor_assets.load_asset(MESH_PATH)
    if mesh is None:
        raise RuntimeError(f"Failed to import {MESH_PATH}")
    bounds = mesh.get_bounds()
    unreal.log_warning(
        "LADY IMPORT: skeletal mesh %s extent (%.1f, %.1f, %.1f) cm"
        % (MESH_PATH, bounds.box_extent.x, bounds.box_extent.y, bounds.box_extent.z))
    return mesh


def import_animations(skeleton):
    for name in ANIMS:
        fbx = FBX_DIR / f"A_Lady_{name}.fbx"
        if not fbx.exists():
            raise RuntimeError(f"Missing {fbx}; run export_lady_character.py first")
        task = unreal.AssetImportTask()
        task.set_editor_property("filename", str(fbx).replace("\\", "/"))
        task.set_editor_property("destination_path", DEST)
        task.set_editor_property("destination_name", f"A_Lady_{name}")
        task.set_editor_property("replace_existing", True)
        task.set_editor_property("automated", True)
        task.set_editor_property("save", True)
        options = unreal.FbxImportUI()
        options.set_editor_property("import_mesh", False)
        options.set_editor_property("import_as_skeletal", True)
        options.set_editor_property("import_materials", False)
        options.set_editor_property("import_textures", False)
        options.set_editor_property("import_animations", True)
        options.set_editor_property("mesh_type_to_import", unreal.FBXImportType.FBXIT_ANIMATION)
        options.set_editor_property("skeleton", skeleton)
        data = options.get_editor_property("anim_sequence_import_data")
        data.set_editor_property("animation_length", unreal.FBXAnimationLengthImportType.FBXALIT_EXPORTED_TIME)
        data.set_editor_property("import_bone_tracks", True)
        data.set_editor_property("import_uniform_scale", 1.0)
        task.set_editor_property("options", options)
        asset_tools.import_asset_tasks([task])
        anim_path = f"{DEST}/A_Lady_{name}"
        if editor_assets.load_asset(anim_path) is None:
            raise RuntimeError(f"Failed to import {anim_path}")
        unreal.log_warning(f"LADY IMPORT: animation {anim_path}")


def create_material(basecolor, normal):
    if editor_assets.does_asset_exist(MATERIAL_PATH):
        editor_assets.delete_asset(MATERIAL_PATH)
    material = asset_tools.create_asset(
        "M_Lady_Base", DEST, unreal.Material, unreal.MaterialFactoryNew())
    if material is None:
        raise RuntimeError(f"Failed to create {MATERIAL_PATH}")

    base_node = mel.create_material_expression(
        material, unreal.MaterialExpressionTextureSample, -420, -180)
    base_node.set_editor_property("texture", basecolor)
    mel.connect_material_property(base_node, "RGB", unreal.MaterialProperty.MP_BASE_COLOR)

    normal_node = mel.create_material_expression(
        material, unreal.MaterialExpressionTextureSample, -420, 80)
    normal_node.set_editor_property("texture", normal)
    normal_node.set_editor_property("sampler_type", unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL)
    mel.connect_material_property(normal_node, "RGB", unreal.MaterialProperty.MP_NORMAL)

    roughness_node = mel.create_material_expression(
        material, unreal.MaterialExpressionConstant, -420, 300)
    roughness_node.set_editor_property("r", 0.82)
    mel.connect_material_property(roughness_node, "", unreal.MaterialProperty.MP_ROUGHNESS)

    mel.recompile_material(material)
    editor_assets.save_asset(MATERIAL_PATH, only_if_is_dirty=False)
    unreal.log_warning(f"LADY IMPORT: material {MATERIAL_PATH}")
    return material


def assign_material(mesh, material):
    materials = mesh.get_editor_property("materials")
    if not materials:
        raise RuntimeError("SK_Lady has no material slots")
    for index in range(len(materials)):
        slot = materials[index]
        slot.material_interface = material
        materials[index] = slot
    mesh.set_editor_property("materials", materials)
    editor_assets.save_asset(MESH_PATH, only_if_is_dirty=False)
    unreal.log_warning(f"LADY IMPORT: assigned {MATERIAL_PATH} to {len(materials)} slot(s)")


def main():
    basecolor = import_texture("T_Lady_BaseColor.jpg", "T_Lady_BaseColor")
    normal = import_texture("T_Lady_Normal.jpg", "T_Lady_Normal", normal=True)
    mesh = import_skeletal_mesh()
    skeleton = mesh.get_editor_property("skeleton")
    if skeleton is None:
        raise RuntimeError("Imported SK_Lady has no skeleton")
    import_animations(skeleton)
    material = create_material(basecolor, normal)
    assign_material(mesh, material)
    unreal.log_warning("LADY IMPORT: done")


main()
