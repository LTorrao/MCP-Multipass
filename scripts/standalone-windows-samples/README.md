# All-in-one Windows samples bundle

Assembles the three standalone Windows sample packages into a single judge download: `dist/MCP-Multipass-Windows-Samples.zip`.

The zip contains `MCP-Multipass-Windows-Samples/` with `Start-All-Samples.bat` (opens web, WPF and Unreal together) plus `Start-WebSample.bat`, `Start-WpfRepos.bat`, `Start-UnrealSample.bat` and a `README.txt`.

## Build

Build the three individual packages first (`scripts/standalone-web-sample/`, `scripts/standalone-wpf-sample/`, and the Unreal archive under `dist/unreal/Windows/`), then:

```bash
node build.mjs
```

It stages from `dist/web-sample/`, `dist/wpf-sample/` and `dist/unreal/Windows/` and zips with .NET `ZipFile.CreateFromDirectory`. `dist/` is gitignored; the bundle is a release artifact, not committed.
