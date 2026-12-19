# Third-party assets — Unreal sample

## Lady character (Grab3D "Business Woman")

- **Asset**: Grab3D *Business Woman* (rigged), source page <https://grab3d.com/models/characters/business-woman/>.
- **Author / publisher**: Grab3D (<https://grab3d.com/>).
- **License**: CC0 1.0 Universal (public domain dedication); the downloaded `LICENSE.txt` and `manifest.json` were verified against the source page. The model is AI-assisted per Grab3D's disclosure (base mesh/textures AI image-to-3D, cleaned/scaled/textured in Blender).
- **Files used**: `business-woman-rigged.fbx` (361,500 triangles, 24-bone rig, walk/run clips, 2048² base color/normal/metallic-roughness maps). The raw FBX and raw textures are **not committed**; only the decimated/recolored Unreal assets under `examples/unreal-sample/Content/Characters/Lady/` and the reproducible scripts in `Tools/` are in the repository.
- **Changes made**: decimated to 30,000 triangles in Blender (rig and skin weights kept); textures resized to 1024×1024; base color recolored with a luminance-preserving region recolor (orange bob hair, white top, grey trousers, white trainer uppers with dark soles, skin kept); procedural idle and jump clips added; walk/run kept from the source pack. See `Tools/README.md`.

## Stock Unreal mannequin (Quinn judge textures)

- `Content/Characters/Mannequins/` ships with the Unreal Engine 5.9 project template and remains under the Unreal Engine EULA; the two judge texture overrides (`T_Quinn_Judge_01_D`, `T_Quinn_Judge_02_D`) and material instances are derived from those stock assets by the scripts in `Tools/`. See `Tools/README.md`.
