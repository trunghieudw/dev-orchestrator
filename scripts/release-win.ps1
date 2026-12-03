param(
  [ValidateSet('stable', 'beta')]
  [string]$Channel = 'stable',
  [switch]$Publish,
  [switch]$SkipSign
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repoRoot

function Invoke-Step {
  param(
    [string]$Title,
    [scriptblock]$Action
  )
  Write-Host "`n==> $Title" -ForegroundColor Cyan
  & $Action
  if ($LASTEXITCODE -ne 0) {
    throw "Step failed ($LASTEXITCODE): $Title"
  }
}

$clearedPasswordAfter = $false
$prevCscLink = $env:CSC_LINK
$prevCscPass = $env:CSC_KEY_PASSWORD
$prevChannel = $env:DEV_ORCHESTRATOR_CHANNEL

try {
  $env:DEV_ORCHESTRATOR_CHANNEL = $Channel

  Invoke-Step 'Running all server & desktop unit tests' { npm test }
  Invoke-Step 'Building server, client & build-info' { npm run build }
  Invoke-Step 'Verifying Zero-Leak invariants' { npm run verify:zero-leak }
  Invoke-Step 'Bundling embedded server into desktop/resources' { node scripts/prepare-desktop-server.mjs }
  Invoke-Step 'Building desktop TypeScript shell' { npm run build -w desktop }

  $signDir = Join-Path $env:USERPROFILE '.dev-orchestrator-signing'
  $pfxPath = Join-Path $signDir 'dev-orchestrator-sign.pfx'
  $cerPath = Join-Path $signDir 'LeTrungHieu-CodeSign.cer'

  if ($SkipSign) {
    Remove-Item Env:CSC_LINK -ErrorAction SilentlyContinue
    Remove-Item Env:CSC_KEY_PASSWORD -ErrorAction SilentlyContinue
    Write-Host '[release-win] -SkipSign set: building unsigned Windows installer.' -ForegroundColor Yellow
  } elseif (Test-Path $pfxPath) {
    $env:CSC_LINK = $pfxPath
    if ([string]::IsNullOrWhiteSpace($env:CSC_KEY_PASSWORD) -and -not [string]::IsNullOrWhiteSpace($env:DEV_ORCH_PFX_PASSWORD)) {
      $env:CSC_KEY_PASSWORD = $env:DEV_ORCH_PFX_PASSWORD
    }
    if ([string]::IsNullOrWhiteSpace($env:CSC_KEY_PASSWORD) -and [Environment]::UserInteractive) {
      $sec = Read-Host -Prompt 'Enter password for PFX code-signing certificate' -AsSecureString
      $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
      try {
        $env:CSC_KEY_PASSWORD = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
        $clearedPasswordAfter = $true
      } finally {
        [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
      }
    }
    Write-Host "[release-win] Code signing enabled via $pfxPath" -ForegroundColor Green
  } else {
    throw "Code-signing certificate not found at $pfxPath. Generate it first or pass -SkipSign."
  }

  $publishMode = if ($Publish) { 'always' } else { 'never' }
  $desktopDir = Join-Path $repoRoot 'desktop'
  Invoke-Step "Packaging Windows installer with electron-builder (publish=$publishMode)" {
    Push-Location $desktopDir
    try {
      npx electron-builder --win --config electron-builder.yml --publish $publishMode
    } finally {
      Pop-Location
    }
  }

  $releaseDir = Join-Path $repoRoot 'release'
  if (-not (Test-Path $releaseDir)) {
    throw "Expected output directory missing: $releaseDir"
  }

  if (Test-Path $cerPath) {
    Copy-Item -Path $cerPath -Destination (Join-Path $releaseDir 'LeTrungHieu-CodeSign.cer') -Force
    Write-Host '[release-win] Copied public certificate LeTrungHieu-CodeSign.cer into release/' -ForegroundColor Green
  }

  $hashTargets = Get-ChildItem -Path $releaseDir -File |
    Where-Object { $_.Name -ne 'SHA256SUMS.txt' -and $_.Extension -in @('.exe', '.yml', '.blockmap', '.cer') } |
    Sort-Object Name

  $lines = @()
  foreach ($item in $hashTargets) {
    $hash = (Get-FileHash -Path $item.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $lines += "$hash  $($item.Name)"
  }
  $sumsPath = Join-Path $releaseDir 'SHA256SUMS.txt'
  [System.IO.File]::WriteAllText($sumsPath, ($lines -join "`n") + "`n", [System.Text.UTF8Encoding]::new($false))

  Write-Host "`n[release-win] Done! Artifacts in release/:" -ForegroundColor Green
  Get-ChildItem -Path $releaseDir -File | Select-Object Name, Length | Format-Table -AutoSize
} finally {
  if ($clearedPasswordAfter) {
    Remove-Item Env:CSC_KEY_PASSWORD -ErrorAction SilentlyContinue
  } elseif ($null -ne $prevCscPass) {
    $env:CSC_KEY_PASSWORD = $prevCscPass
  }
  if ($null -ne $prevCscLink) {
    $env:CSC_LINK = $prevCscLink
  } else {
    Remove-Item Env:CSC_LINK -ErrorAction SilentlyContinue
  }
  if ($null -ne $prevChannel) {
    $env:DEV_ORCHESTRATOR_CHANNEL = $prevChannel
  } else {
    Remove-Item Env:DEV_ORCHESTRATOR_CHANNEL -ErrorAction SilentlyContinue
  }
  Pop-Location
}
