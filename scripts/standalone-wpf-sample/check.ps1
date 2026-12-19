$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$exe = Join-Path $repoRoot 'dist\wpf-sample\WpfRepos.exe'
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("wpf-smoke-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
$oldLocal = $env:LOCALAPPDATA
$env:LOCALAPPDATA = $tmp
try {
  $p = Start-Process -FilePath $exe -PassThru
  $title = ''
  for ($i = 0; $i -lt 50; $i++) {
    Start-Sleep -Milliseconds 200
    $p.Refresh()
    if ($p.HasExited) { throw "WpfRepos.exe exited early with code $($p.ExitCode)" }
    if ($p.MainWindowTitle) { $title = $p.MainWindowTitle; break }
  }
  if (-not $title) { throw "WpfRepos.exe did not show a window within 10s" }
  Write-Output "SMOKE PASS: window title = $title"
  $p | Stop-Process -Force
} finally {
  $env:LOCALAPPDATA = $oldLocal
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
