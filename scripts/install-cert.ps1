param(
  [string]$CertPath = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$candidates = @(
  $CertPath,
  (Join-Path $repoRoot 'release\LeTrungHieu-CodeSign.cer'),
  (Join-Path $PSScriptRoot 'LeTrungHieu-CodeSign.cer'),
  (Join-Path (Get-Location).Path 'LeTrungHieu-CodeSign.cer'),
  (Join-Path $env:USERPROFILE '.dev-orchestrator-signing\LeTrungHieu-CodeSign.cer')
) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }

$resolved = $null
foreach ($candidate in $candidates) {
  if (Test-Path $candidate) {
    $resolved = (Resolve-Path $candidate).Path
    break
  }
}

if (-not $resolved) {
  throw 'Không tìm thấy file LeTrungHieu-CodeSign.cer. Hãy đặt file cùng thư mục hoặc truyền -CertPath.'
}

Write-Host "Đang cài đặt chứng chỉ vào Cert:\CurrentUser\Root từ: $resolved" -ForegroundColor Cyan
$imported = Import-Certificate -FilePath $resolved -CertStoreLocation 'Cert:\CurrentUser\Root'
Write-Host "Hoàn tất! Thumbprint: $($imported.Thumbprint)" -ForegroundColor Green
