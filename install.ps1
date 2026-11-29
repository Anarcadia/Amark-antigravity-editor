$ErrorActionPreference = "Stop"

$RepoDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ReleaseDir = Join-Path $RepoDir "release\amark"
$TargetParent = Join-Path $HOME ".gemini\config\plugins"
$TargetDir = Join-Path $TargetParent "amark"

if (-not (Test-Path $ReleaseDir)) {
  $PkgJson = Join-Path $RepoDir "package.json"
  if (Test-Path $PkgJson) {
    Write-Host "[Amark] Building self-contained plugin bundle..."
    Push-Location $RepoDir
    try {
      pnpm install
      pnpm run release:pack
    } finally {
      Pop-Location
    }
  } else {
    Write-Error "Error: release\amark bundle not found."
    exit 1
  }
}

New-Item -ItemType Directory -Force -Path $TargetParent | Out-Null
if (Test-Path $TargetDir) {
  Remove-Item -Recurse -Force $TargetDir
}
Copy-Item -Recurse -Force $ReleaseDir $TargetDir

Write-Host "✅ Installed Amark to $TargetDir"
Write-Host "   Open Google Antigravity -> Side Pane (+) -> Amark to start editing."
