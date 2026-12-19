# Unreal sample asset tools

Reproducible asset pipelines for the showcase character and the earlier Quinn
judge outfit. Raw downloaded packs and scratch build output (`lady-build/`,
`source-textures/`, `output/`) are gitignored and never committed; the generated
`.uasset` files under `Content/Characters/Lady/` and `Content/Characters/Mannequins/`
are committed.

## Lady character pipeline (Grab3D "Business Woman", CC0)

Source: Grab3D *Business Woman* (rigged), <https://grab3d.com/models/characters/business-woman/>,
CC0 1.0; see [`../THIRD_PARTY.md`](../THIRD_PARTY.md). The raw FBX is 361,500
triangles with a 24-bone rig, walk/run clips and 2048² textures.

| File | Purpose |
| --- | --- |
| `export_lady_character.py` | Blender 4.5 headless: imports `business-woman-rigged.fbx`, writes `lady-build/geom.npz` (original triangle positions + UVs), decimates to 30,000 triangles keeping the rig/weights/UVs, adds procedural `idle` and `jump` clips (source pack ships only walk/run), exports `SK_Lady.fbx` and `A_Lady_{Idle,Walk,Run,Jump}.fbx` (armature-only baked clips). |
| `recolor_lady_texture.py` | Python + Pillow/numpy: luminance-preserving recolor in texture space using `geom.npz` region classification. Target look: orange bob hair, white top (jacket + blouse), grey trousers, white trainer uppers with dark soles; skin is kept. Writes 1024² `T_Lady_BaseColor.jpg` and `T_Lady_Normal.jpg`. |
| `import_lady_character.py` | Unreal Editor Python: imports textures (`T_Lady_BaseColor`, `T_Lady_Normal`), `SK_Lady` + `SK_Lady_Skeleton` (`import_uniform_scale = 1.0` -> ~170 cm tall), the four animations, builds `M_Lady_Base` (base color + normal + roughness) and assigns it to the mesh. |
| `verify_lady_character.py` | Unreal Editor Python: asserts mesh/skeleton, height/width bounds, material/texture wiring, animation skeletons/lengths and the `AMcpShowcaseCharacter` CDO wiring; logs `LADY VERIFY PASS`. |

Region labels used by `recolor_lady_texture.py`: `0` skin/keep, `1` hair (orange),
`2` top (white), `3` trousers (grey), `4` trainer upper (white), `5` sole (dark).
Classification is per triangle from the original geometry + source base color:
hair `z > 1.5` dark; top `0.95 < z <= 1.5` non-skin plus lower sleeves `|x| >= 0.25`;
trousers `0.3 < z <= 0.95`, `|x| < 0.25`; trainers `z <= 0.3`; sole `z <= 0.045`.
The recolor scales each region's luminance around its mean to the target sRGB
color, preserving the source shading/creases.

### Run

Requires Blender 4.5, Python with `Pillow` + `numpy`, and UE 5.9.

```bat
set UE=X:\UnrealEngine-5.9.0-preview-1\Engine\Binaries\Win64\UnrealEditor-Cmd.exe
set UP=X:\MCP-Multipass\examples\unreal-sample\UnrealSample.uproject
set T=X:\MCP-Multipass\examples\unreal-sample\Tools

blender -b -P "%T%\export_lady_character.py" -- <business-woman-rigged.fbx> "%T%\lady-build"
rem extract business-woman-rigged_basecolor.png and business-woman-rigged_normal.png
rem from the raw FBX into a scratch source-textures directory, then:
python "%T%\recolor_lady_texture.py" --geom "%T%\lady-build\geom.npz" --source-dir <raw-textures> --out "%T%\lady-build"
"%UE%" "%UP%" -run=pythonscript -script="%T%\import_lady_character.py" -unattended -nosplash -stdout -AllowCommandletRendering
"%UE%" "%UP%" -run=pythonscript -script="%T%\verify_lady_character.py" -unattended -nosplash -stdout
```

`import_lady_character.py` expects a clean `/Game/Characters/Lady` (no stale
assets); it replaces same-named assets but does not delete unrelated ones.
`-AllowCommandletRendering` is required for material compilation in the
commandlet. The old low-poly Quaternius assets were removed when this pipeline
replaced them; no orphan `.uasset` files remain.

## Quinn judge outfit pipeline (T11, stock mannequin textures)

Turns the stock Unreal Quinn mannequin into the original "judge" look (orange
hair, white t-shirt, grey trousers, white/grey trainers), built only from
`Content/Characters/Mannequins/`.

| File | Purpose |
| --- | --- |
| `export_quinn_textures.py` | Unreal Editor Python: exports `T_Quinn_01_D` / `T_Quinn_02_D` to `source-textures/*.png`. |
| `quinn_regions_01.png`, `quinn_regions_02.png` | Region masks (1024x1024) derived from the `SKM_Quinn_Simple` UV islands and 3D geometry. |
| `recolor_quinn.py` | Pillow + numpy: luminance-preserving recolor into `output/T_Quinn_Judge_01_D.png` / `output/T_Quinn_Judge_02_D.png`. |
| `import_quinn_judge.py` | Unreal Editor Python: imports the recolored textures and creates `MI_Quinn_Judge_01` / `MI_Quinn_Judge_02`. |
| `verify_quinn_judge.py` | Unreal Editor Python: asserts textures and material instances. |

Region labels: `0` unused, `1` hair, `2` skin, `3` t-shirt, `4` trousers,
`5` trainer upper, `6` sole, `7` midsole accent.

```bat
"%UE%" "%UP%" -run=pythonscript -script="%T%\export_quinn_textures.py" -unattended -nosplash -stdout
python "%T%\recolor_quinn.py" --source-dir "%T%\source-textures"
"%UE%" "%UP%" -run=pythonscript -script="%T%\import_quinn_judge.py" -unattended -nosplash -stdout
"%UE%" "%UP%" -run=pythonscript -script="%T%\verify_quinn_judge.py" -unattended -nosplash -stdout
```
