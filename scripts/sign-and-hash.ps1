param(
  [string]$TargetDir = "./release",
  [string]$PfxPath = "",
  [string]$PfxPassword = "",
  [string]$TimestampUrl = "http://timestamp.digicert.com",
  [switch]$VerifyOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Resolve-EffectivePfxPath {
  param([string]$Explicit)
  if (-not [string]::IsNullOrWhiteSpace($Explicit)) {
    return $Explicit.Trim()
  }
  if (-not [string]::IsNullOrWhiteSpace($env:DEV_ORCH_PFX_PATH)) {
    return $env:DEV_ORCH_PFX_PATH.Trim()
  }
  return (Join-Path $env:USERPROFILE ".dev-orchestrator-signing\dev-orchestrator-sign.pfx")
}

function Find-SignTool {
  $cmd = Get-Command "signtool.exe" -ErrorAction SilentlyContinue
  if ($cmd) {
    return $cmd.Source
  }
  $kitsRoot = "${env:ProgramFiles(x86)}\Windows Kits\10\bin"
  if (Test-Path $kitsRoot) {
    $candidates = Get-ChildItem -Path $kitsRoot -Filter "signtool.exe" -Recurse -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match "\\x64\\signtool\.exe$" } |
      Sort-Object FullName -Descending
    if ($candidates -and $candidates.Count -gt 0) {
      return $candidates[0].FullName
    }
  }
  return $null
}

function Get-PlainPassword {
  param([string]$Explicit)
  if (-not [string]::IsNullOrWhiteSpace($Explicit)) {
    return $Explicit
  }
  if (-not [string]::IsNullOrWhiteSpace($env:DEV_ORCH_PFX_PASSWORD)) {
    return $env:DEV_ORCH_PFX_PASSWORD
  }
  if ([Environment]::UserInteractive) {
    $sec = Read-Host -Prompt "Enter password for PFX certificate" -AsSecureString
    $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    try {
      return [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
    } finally {
      [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
  }
  throw "Missing PFX password. Pass -PfxPassword or set DEV_ORCH_PFX_PASSWORD."
}

function Sign-BinaryWithSignTool {
  param(
    [string]$SignToolPath,
    [string]$FilePath,
    [string]$CertFile,
    [string]$Password,
    [string]$TsaUrl
  )
  $tsArgs = @("sign", "/fd", "SHA256", "/f", $CertFile, "/p", $Password, "/tr", $TsaUrl, "/td", "SHA256", $FilePath)
  & $SignToolPath @tsArgs | Out-Null
  if ($LASTEXITCODE -eq 0) {
    return "signed+timestamp"
  }
  Write-Warning "Timestamp server unreachable for $(Split-Path -Leaf $FilePath); retrying without timestamp..."
  $noTsArgs = @("sign", "/fd", "SHA256", "/f", $CertFile, "/p", $Password, $FilePath)
  & $SignToolPath @noTsArgs | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "signtool.exe failed for $FilePath (exit code $LASTEXITCODE)"
  }
  return "signed-no-timestamp"
}

function Sign-BinaryWithPowerShell {
  param(
    [string]$FilePath,
    [System.Security.Cryptography.X509Certificates.X509Certificate2]$Cert,
    [string]$TsaUrl
  )
  $sig = Set-AuthenticodeSignature -FilePath $FilePath -Certificate $Cert -HashAlgorithm SHA256 -TimestampServer $TsaUrl
  if ($sig.Status -eq "Valid" -or ($sig.SignerCertificate -ne $null -and $sig.Status -ne "HashMismatch" -and $sig.Status -ne "NotSigned")) {
    return "signed+timestamp"
  }
  Write-Warning "Timestamp signing failed ($($sig.StatusMessage)) for $(Split-Path -Leaf $FilePath); retrying without timestamp..."
  $sigFallback = Set-AuthenticodeSignature -FilePath $FilePath -Certificate $Cert -HashAlgorithm SHA256
  if ($sigFallback.SignerCertificate -eq $null -or $sigFallback.Status -eq "NotSigned" -or $sigFallback.Status -eq "HashMismatch") {
    throw "Set-AuthenticodeSignature failed for ${FilePath}: $($sigFallback.Status) - $($sigFallback.StatusMessage)"
  }
  return "signed-no-timestamp"
}

if (-not (Test-Path $TargetDir)) {
  Write-Error "Target directory does not exist: $TargetDir"
  exit 1
}

$resolvedTarget = (Resolve-Path $TargetDir).Path
$sumsFile = Join-Path $resolvedTarget "SHA256SUMS.txt"

if ($VerifyOnly) {
  Write-Host "[verify:release] Inspecting $resolvedTarget" -ForegroundColor Cyan
  $hasFailure = $false

  $signables = @(Get-ChildItem -Path $resolvedTarget -File | Where-Object { $_.Extension -in @(".exe", ".msi") } | Sort-Object Name)
  foreach ($bin in $signables) {
    $sig = Get-AuthenticodeSignature -FilePath $bin.FullName
    if ($sig.Status -eq "Valid") {
      Write-Host "  [SIGN OK] $($bin.Name) — $($sig.SignerCertificate.Subject)" -ForegroundColor Green
    } elseif ($sig.Status -eq "UnknownError" -and $sig.SignerCertificate -ne $null) {
      Write-Host "  [SIGN SELF-SIGNED] $($bin.Name) — $($sig.SignerCertificate.Subject) (install .cer into Trusted Root to mark Valid)" -ForegroundColor Yellow
    } else {
      Write-Host "  [SIGN FAIL] $($bin.Name) — Status: $($sig.Status) ($($sig.StatusMessage))" -ForegroundColor Red
      $hasFailure = $true
    }
  }

  if (-not (Test-Path $sumsFile)) {
    Write-Host "  [HASH FAIL] Missing SHA256SUMS.txt in $resolvedTarget" -ForegroundColor Red
    exit 1
  }

  $lines = @(Get-Content -Path $sumsFile | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  if ($lines.Count -eq 0) {
    Write-Host "  [HASH FAIL] SHA256SUMS.txt is empty" -ForegroundColor Red
    exit 1
  }

  foreach ($line in $lines) {
    if ($line -notmatch "^([a-fA-F0-9]{64})\s{2}(.+)$") {
      Write-Host "  [HASH FAIL] Malformed entry in SHA256SUMS.txt: $line" -ForegroundColor Red
      $hasFailure = $true
      continue
    }
    $expectedHash = $Matches[1].ToLowerInvariant()
    $fileName = $Matches[2].Trim()
    $artifactPath = Join-Path $resolvedTarget $fileName
    if (-not (Test-Path $artifactPath)) {
      Write-Host "  [HASH FAIL] Missing file listed in SHA256SUMS.txt: $fileName" -ForegroundColor Red
      $hasFailure = $true
      continue
    }
    $actualHash = (Get-FileHash -Path $artifactPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $expectedHash) {
      Write-Host "  [HASH FAIL] Mismatch for $fileName" -ForegroundColor Red
      $hasFailure = $true
    } else {
      Write-Host "  [HASH OK] $fileName ($($actualHash.Substring(0, 12))...)" -ForegroundColor Green
    }
  }

  if ($hasFailure) {
    Write-Host "[verify:release] Verification FAILED." -ForegroundColor Red
    exit 1
  }
  Write-Host "[verify:release] Verification PASSED ($($lines.Count) artifacts)." -ForegroundColor Green
  exit 0
}

Write-Host "[sign:release] Target directory: $resolvedTarget" -ForegroundColor Cyan

$signables = @(Get-ChildItem -Path $resolvedTarget -File | Where-Object { $_.Extension -in @(".exe", ".msi") } | Sort-Object Name)
$effectivePfx = Resolve-EffectivePfxPath -Explicit $PfxPath

if ($signables.Count -gt 0) {
  if (Test-Path $effectivePfx) {
    $plainPwd = Get-PlainPassword -Explicit $PfxPassword
    $signTool = Find-SignTool
    $certObj = $null
    if (-not $signTool) {
      $flags = [System.Security.Cryptography.X509Certificates.X509KeyStorageFlags]::Exportable
      $certObj = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($effectivePfx, $plainPwd, $flags)
    }

    try {
      foreach ($bin in $signables) {
        if ($signTool) {
          $mode = Sign-BinaryWithSignTool -SignToolPath $signTool -FilePath $bin.FullName -CertFile $effectivePfx -Password $plainPwd -TsaUrl $TimestampUrl
        } else {
          $mode = Sign-BinaryWithPowerShell -FilePath $bin.FullName -Cert $certObj -TsaUrl $TimestampUrl
        }
        Write-Host "  [SIGNED] $($bin.Name) ($mode)" -ForegroundColor Green
      }
    } finally {
      if ($certObj -ne $null) {
        $certObj.Dispose()
      }
    }
  } else {
    Write-Warning "PFX certificate not found at $effectivePfx. Skipping Authenticode signing; set DEV_ORCH_PFX_PATH or create cert first."
  }
} else {
  Write-Host "  No .exe or .msi files found to sign in $resolvedTarget." -ForegroundColor DarkGray
}

$artifacts = @(Get-ChildItem -Path $resolvedTarget -File | Where-Object { $_.Extension -in @(".exe", ".msi", ".zip", ".cer") } | Sort-Object Name)
if ($artifacts.Count -eq 0) {
  Write-Warning "No release artifacts (.exe, .msi, .zip, .cer) found in $resolvedTarget. SHA256SUMS.txt not updated."
  exit 0
}

$hashLines = New-Object System.Collections.Generic.List[string]
foreach ($item in $artifacts) {
  $hash = (Get-FileHash -Path $item.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  $hashLines.Add("$hash  $($item.Name)")
  Write-Host "  [SHA256] $($item.Name) -> $($hash.Substring(0, 16))..." -ForegroundColor Green
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($sumsFile, ($hashLines -join "`n") + "`n", $utf8NoBom)
Write-Host "[sign:release] Wrote $sumsFile ($($artifacts.Count) files)." -ForegroundColor Cyan
exit 0
