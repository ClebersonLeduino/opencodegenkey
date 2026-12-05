$dev = (adb devices) 2>&1 | Select-String "device$"
if (-not $dev) { Write-Host "FALHOU: aparelho nao conectado"; exit 1 }
adb shell su -c "svc wifi disable" 2>&1 | Out-Null
adb shell su -c "svc data enable" 2>&1 | Out-Null
Start-Sleep 10
adb shell su -c "pkill tinyproxy" 2>&1 | Out-Null
adb shell su -c "env LD_LIBRARY_PATH=/data/data/com.termux/files/usr/lib /data/data/com.termux/files/usr/bin/tinyproxy" 2>&1 | Out-Null
Start-Sleep 3
adb forward tcp:18080 tcp:18080 2>&1 | Out-Null
$ip = curl.exe -s --max-time 15 -x http://127.0.0.1:18080 https://api.ipify.org
if (-not $ip) { Write-Host "FALHOU: egresso movel sem resposta"; exit 1 }
Write-Host "movel OK: $ip"