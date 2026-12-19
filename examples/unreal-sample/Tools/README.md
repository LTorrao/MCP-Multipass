# Unreal sample asset tools (Quinn judge outfit)

Reproducible pipeline that turns the stock Unreal Quinn mannequin into the
"judge" look used by `AMcpShowcaseCharacter`: a woman with **orange hair, white
t-shirt, grey trousers and white/grey trainers**, built only from the existing
Quinn assets in `Content/Characters/Mannequins/` (no downloaded, Fab or
MetaHuman assets).

| File | Purpose |
| --- | --- |
| `export_quinn_textures.py` | Unreal Editor Python: exports `T_Quinn_01_D` / `T_Quinn_02_D` to `source-textures/*.png`. |
| `quinn_regions_01.png`, `quinn_regions_02.png` | Region masks (1024x1024) mapping each texture pixel to a body region, derived from the `SKM_Quinn_Simple` UV islands and 3D geometry. |
| `recolor_quinn.py` | Pillow + numpy: luminance-preserving recolor into `output/T_Quinn_Judge_01_D.png` and `output/T_Quinn_Judge_02_D.png`. |
| `import_quinn_judge.py` | Unreal Editor Python: imports the recolored textures and creates `MI_Quinn_Judge_01` / `MI_Quinn_Judge_02`. |
| `verify_quinn_judge.py` | Unreal Editor Python: asserts textures, material instances and the `AMcpShowcaseCharacter` CDO wiring. |
| `verify_aria_character.py` | Unreal Editor Python: asserts the Aria Blake mesh/skeleton/bounds, 30 material slots, four animation sequences and the `AMcpShowcaseCharacter` CDO wiring. |

## Region labels

`0` unused, `1` hair (orange), `2` skin, `3` t-shirt (white), `4` trousers
(grey), `5` trainer upper (white), `6` sole (dark grey), `7` midsole accent
(grey). The character has two material slots with separate diffuse atlases
(`T_Quinn_01_D` for head/skin/upper arms/trousers/shoes, `T_Quinn_02_D` for
torso/forearms/hands), so both atlases are recolored and both material
instances point at their recolored atlas.

## Run

Requires UE 5.9 (`UnrealEditor-Cmd.exe`) and Python with `Pillow` + `numpy`.

```bat
set UE=X:\UnrealEngine-5.9.0-preview-1\Engine\Binaries\Win64\UnrealEditor-Cmd.exe
set UP=X:\MCP-Multipass\examples\unreal-sample\UnrealSample.uproject
set T=X:\MCP-Multipass\examples\unreal-sample\Tools

"%UE%" "%UP%" -run=pythonscript -script="%T%\export_quinn_textures.py" -unattended -nosplash -stdout
python "%T%\recolor_quinn.py" --source-dir "%T%\source-textures"
"%UE%" "%UP%" -run=pythonscript -script="%T%\import_quinn_judge.py" -unattended -nosplash -stdout
"%UE%" "%UP%" -run=pythonscript -script="%T%\verify_quinn_judge.py" -unattended -nosplash -stdout
```

## Aria Blake showcase character

The current showcase character is the unmodified **Aria Blake** asset set under
`Content/AriaBlake/` (copied from the local `AriaBlake_Unreal/` source project,
which is gitignored). No recolor or import pipeline is needed; verify the
wiring with:

```bat
"%UE%" "%UP%" -run=pythonscript -script="%T%\verify_aria_character.py" -unattended -nosplash -stdout
```

Expected output ends with `ARIA VERIFY PASS`.

## Quinn judge outfit pipeline

`import_quinn_judge.py` copies the import settings of the stock diffuse
textures and keeps the original normal/MRA maps by inheriting from
`MI_Quinn_01` / `MI_Quinn_02`; it only overrides `Base Texture` and sets
`Paint Tint` to white so the material's paint-sphere blend leaves the recolored
albedo untouched. `source-textures/` and `output/` are scratch output and are
not committed.
