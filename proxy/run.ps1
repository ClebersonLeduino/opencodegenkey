param([int]$Target = 3)
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
if (-not (Get-NetTCPConnection -LocalPort 18081 -ErrorAction SilentlyContinue)) {
  Start-Process node -ArgumentList "$root\proxy\pc-proxy.mjs" -WindowStyle Hidden
  Start-Sleep 2
}
& "$root\proxy\phone-up.ps1"
& "$root\proxy\preflight.ps1"
if ($LASTEXITCODE -ne 0) { Write-Host "preflight reprovado"; exit 1 }
node src/core/farm.mjs --target $Target