param([int]$Min = 2)
$pools = "pools\proxies.txt"
if (-not (Test-Path $pools)) { Write-Host "sem pools/proxies.txt"; exit 1 }
$ips = @()
$i = 0
foreach ($line in (Get-Content $pools | Where-Object { $_.Trim() -and -not $_.StartsWith("#") })) {
  $i++
  $u = if ($line -match "^http") { $line.Trim() } else { "http://" + $line.Trim() }
  $ip = curl.exe -s --max-time 15 -x $u https://api.ipify.org
  if ($ip) { Write-Host "[$i] OK  $u -> $ip"; $ips += $ip } else { Write-Host "[$i] MORTO $u" }
}
$distintos = ($ips | Select-Object -Unique).Count
Write-Host "egressos vivos distintos: $distintos (minimo $Min)"
if ($distintos -lt $Min) { Write-Host "ABORTAR"; exit 1 }