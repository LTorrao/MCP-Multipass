# Copyright contributors to the MCP Multipass project (Apache 2.0).
"""Blender script: prepare the CC0 Grab3D "Business Woman" Lady character for Unreal.

Run with Blender 4.5 (headless):

    blender -b -P export_lady_character.py -- <business-woman-rigged.fbx> [<output dir>]

`<business-woman-rigged.fbx>` is the raw rigged FBX from Grab3D (CC0; see
`../THIRD_PARTY.md`; raw downloads are never committed). The script:

* decimates the 300k-triangle mesh to 30,000 triangles while keeping the
  24-bone armature, vertex groups/skin weights and UVs,
* writes `geom.npz` (original triangle positions + UVs) for
  `recolor_lady_texture.py`'s region classification,
* adds a subtle procedural `idle` clip and a simple `jump` clip (the source
  pack only ships walk and run),
* exports `SK_Lady.fbx` (mesh + armature, rest pose) and one armature-only FBX
  per clip: `A_Lady_Idle.fbx`, `A_Lady_Walk.fbx`, `A_Lady_Run.fbx`,
  `A_Lady_Jump.fbx` into the output directory (default `Tools/lady-build/`,
  which is gitignored).
"""

import math
import os
import sys

import bpy
import numpy as np
from mathutils import Euler

DEFAULT_OUTPUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "lady-build")
TARGET_TRIANGLES = 30000


def write_geom(mesh, outdir):
    me = mesh.data
    me.calc_loop_triangles()
    co = np.array([tuple(v.co) for v in me.vertices], dtype=np.float32)
    loop_vi = np.array([loop.vertex_index for loop in me.loops], dtype=np.int32)
    loop_uv = np.array([tuple(uv.uv) for uv in me.uv_layers.active.data], dtype=np.float32)
    tri_loops = np.array([tuple(t.loops) for t in me.loop_triangles], dtype=np.int32)
    np.savez(
        os.path.join(outdir, "geom.npz"),
        tri_pos=co[loop_vi[tri_loops]],
        tri_uv=loop_uv[tri_loops],
    )
    print("WROTE geom.npz", len(tri_loops), "triangles")


def add_clip(arm, name):
    pose = arm.pose.bones
    act = bpy.data.actions.new(name)
    arm.animation_data.action = act
    if name == "idle":
        frames = [1, 25, 49]
        dz = [0.0, 0.004, 0.0]
        spine_deg = [0.0, 1.5, 0.0]
        head_deg = [0.0, -1.5, 0.0]
    else:
        frames = [1, 8, 16, 24, 32]
        dz = [0.0, -0.06, 0.22, 0.02, 0.0]
        spine_deg = [0.0, 4.0, -2.0, 2.0, 0.0]
        head_deg = None
    hips = pose["Hips"]
    for f, d in zip(frames, dz):
        hips.location = (0, 0, d)
        hips.keyframe_insert("location", frame=f)
    spine = pose["Spine"]
    for f, ang in zip(frames, spine_deg):
        spine.rotation_euler = Euler((math.radians(ang), 0, 0), "XYZ")
        spine.keyframe_insert("rotation_euler", frame=f)
    if head_deg is not None:
        head = pose["Head"]
        for f, ang in zip(frames, head_deg):
            head.rotation_euler = Euler((0, math.radians(ang), 0), "XYZ")
            head.keyframe_insert("rotation_euler", frame=f)
    act.use_cyclic = name == "idle"
    return act


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if not argv:
        raise SystemExit("Usage: blender -b -P export_lady_character.py -- <business-woman-rigged.fbx> [<output dir>]")
    source = argv[0]
    outdir = argv[1] if len(argv) > 1 else DEFAULT_OUTPUT
    os.makedirs(outdir, exist_ok=True)

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(filepath=source)
    mesh = bpy.data.objects["char1"]
    arm = bpy.data.objects["Armature"]
    mesh.name = "Lady"
    arm.name = "Armature"

    write_geom(mesh, outdir)

    me = mesh.data
    me.calc_loop_triangles()
    before = len(me.loop_triangles)
    mod = mesh.modifiers.new("dec", "DECIMATE")
    mod.ratio = TARGET_TRIANGLES / before
    mod.use_collapse_triangulate = True
    bpy.context.view_layer.objects.active = mesh
    bpy.ops.object.modifier_apply(modifier=mod.name)
    me.calc_loop_triangles()
    print("DECIMATED", before, "->", len(me.loop_triangles))

    arm.animation_data_create()
    for action in list(bpy.data.actions):
        if action.name not in ("Armature|walk", "Armature|run"):
            bpy.data.actions.remove(action)
    add_clip(arm, "idle")
    add_clip(arm, "jump")
    arm.animation_data.action = None
    bpy.context.scene.frame_set(1)

    def export(path, arm_only=False, frame_start=None, frame_end=None):
        if frame_start is not None:
            bpy.context.scene.frame_start = frame_start
            bpy.context.scene.frame_end = frame_end
        bpy.ops.object.select_all(action="DESELECT")
        if arm_only:
            arm.select_set(True)
            bpy.context.view_layer.objects.active = arm
            object_types = {"ARMATURE"}
        else:
            mesh.select_set(True)
            arm.select_set(True)
            bpy.context.view_layer.objects.active = arm
            object_types = {"ARMATURE", "MESH"}
        bpy.ops.export_scene.fbx(
            filepath=path, use_selection=True, object_types=object_types,
            global_scale=1.0, apply_unit_scale=True, apply_scale_options="FBX_SCALE_ALL",
            axis_forward="-Z", axis_up="Y", use_space_transform=True, bake_space_transform=True,
            add_leaf_bones=False, primary_bone_axis="Y", secondary_bone_axis="X",
            armature_nodetype="NULL", use_mesh_modifiers=True, mesh_smooth_type="FACE",
            bake_anim=(frame_start is not None), bake_anim_use_all_bones=True,
            bake_anim_use_nla_strips=False, bake_anim_use_all_actions=False,
            bake_anim_force_startend_keying=True, bake_anim_step=1.0,
            bake_anim_simplify_factor=0.0, path_mode="AUTO")

    export(os.path.join(outdir, "SK_Lady.fbx"))
    print("EXPORTED SK_Lady.fbx")
    clips = {"walk": "Walk", "run": "Run", "idle": "Idle", "jump": "Jump"}
    for action in bpy.data.actions:
        key = action.name.split("|")[-1]
        if key not in clips:
            continue
        arm.animation_data_create()
        arm.animation_data.action = action
        try:
            if action.slots:
                arm.animation_data.action_slot = action.slots[0]
        except Exception as error:
            print("slot assignment skipped:", error)
        start, end = int(action.frame_range[0]), int(action.frame_range[1])
        export(os.path.join(outdir, f"A_Lady_{clips[key]}.fbx"),
               arm_only=True, frame_start=start, frame_end=end)
        print(f"EXPORTED A_Lady_{clips[key]}.fbx {start}-{end}")


if __name__ == "__main__":
    main()
