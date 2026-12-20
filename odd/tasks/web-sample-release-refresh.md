# Web sample release refresh

Feature: package and verify refreshed standalone web downloads. This is a separate release work unit from the Unreal preview; sprint behavior remains governed by `odd/tasks/mvp-sprint.md`.

## Specs

S1 — Release scope.
“perfect, can you please update the 1 click releases for mac and windows of the webpage sample?”
“Windows update + macOS previews”
“Commit and push the web sample source and build updates. Publish Windows x64, plus clearly labeled unnotarized Mac previews for Apple Silicon and Intel.”

S2 — Local web update to package.
“I would like to slightly improve the design, but keeping the structure of the page as it is (I guess we mainly would edit just the css).”
“the design is ok, but the hugging face integration appears to no longer work”
“All is perfect, now I just need the icont on the top left to be double its current size, please”

## Tasks

T1 | S2 | done | Verify and commit existing web app updates separately from build changes | commits: d1f6529, 49d1324
T2 | S1 | done locally | Prepare the cross-platform build and extracted-archive smoke workflow | commit: a27e50a
T3 | S1, S2 | done | Reviewed commits pushed; built and smoke-tested on all three target runners; published and verified assets | build commit: 591c70c

## Log

L1 — “perfect, can you please update the 1 click releases for mac and windows of the webpage sample?”

L2 — Selected “Windows update + macOS previews”: “Commit and push the web sample source and build updates. Publish Windows x64, plus clearly labeled unnotarized Mac previews for Apple Silicon and Intel.”

L3 — T1: 14/14 web feed tests, source smoke, and diff check passed. CSS and feed source are in d1f6529 and 49d1324 on `build/web-sample-release-refresh`. Unrelated local files and design artboards are excluded from this release unit.

L4 — T2: launcher regression observed RED then GREEN. Locally passed launcher test, JavaScript and YAML syntax checks, and diff check. Separate review slice: a27e50a, based on 49d1324. Target-runner packaging and extracted-archive smoke checks belong to T3 and are not yet verified.

L5 — T3: User approved restoring the optional release-tag input with explicit replacement opt-in. The structural check failed before the change and passed after; 36 added + 2 removed lines in 591c70c. Native review `review-48c581b869acfef5` approved the correction and acknowledged receipt. No artifact was uploaded by this review. Branch pushed and remote HEAD verified; artifact-only CI dispatched on 591c70c. No releases changed yet.

L6 — T3: GitHub Actions run 50601319467 succeeded on 591c70c. Windows x64, Mac arm64, and Mac x64 each passed smoke from a fresh archive extraction. Node 20 action-runtime deprecation notices were non-failing. First delivery attempt stopped before any upload because macOS Python 3.9 lacks `hashlib.file_digest`; corrected delivery computes digests with `shasum` instead.

L7 — T3: published three refreshed assets on the existing v0.2.0 release: Windows x64, Mac arm64 preview, and Mac x64 preview. GitHub reported all three uploaded SHA-256 digests equal to the CI archives; the new notes link the exact assets and preserve the original notes and asset IDs. macOS packages remain unnotarized. Feature branch supplied the build; `main` and the release tag were not moved.
