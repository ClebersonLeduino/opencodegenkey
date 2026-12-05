$ErrorActionPreference = "SilentlyContinue"
$nodePath = "C:\Program Files\nodejs\node.exe"
$proxyScript = "C:\Users\Administrador\.config\opencode\oai-proxy\proxy.js"
$daemonScript = "C:\Users\Administrador\.config\opencode\opencodegenkey\daemon.mjs"
$keepAliveVbs = "C:\Users\Administrador\.config\opencode\opencodegenkey\keep_alive.vbs"
$logFile = "C:\Users\Administrador\.config\opencode\opencodegenkey\auto_healer.log"

function Write-HealLog([string]$msg) {
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $line = "[$ts] $msg"
    Add-Content -Path $logFile -Value $line -Encoding UTF8 -ErrorAction SilentlyContinue
}

# 1. Checa Porta 8097 (OAI-Proxy)
$p8097Ok = $false
try {
    $res = Invoke-WebRequest -Uri "http://127.0.0.1:8097/health" -TimeoutSec 2 -UseBasicParsing
    if ($res.StatusCode -eq 200) { $p8097Ok = $true }
} catch {
    $p8097Ok = $false
}

if (-not $p8097Ok) {
    Write-HealLog "ALERTA: Porta 8097 offline ou travada. Auto-recuperando..."
    try {
        $conns = Get-NetTCPConnection -LocalPort 8097 -ErrorAction SilentlyContinue
        foreach ($c in $conns) {
            if ($c.OwningProcess -gt 0) {
                Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
                Write-HealLog "Processo zumbi porta 8097 (PID $($c.OwningProcess)) finalizado."
            }
        }
    } catch {}

    Start-Process -FilePath $nodePath -ArgumentList "`"$proxyScript`"" -WindowStyle Hidden
    Start-Sleep -Seconds 2
    Write-HealLog "OAI-Proxy reiniciado com sucesso."
}

# 2. Checa Porta 8098 (Daemon Watchdog)
$p8098Ok = $false
try {
    $res = Invoke-WebRequest -Uri "http://127.0.0.1:8098/health" -TimeoutSec 2 -UseBasicParsing
    if ($res.StatusCode -eq 200) { $p8098Ok = $true }
} catch {
    $p8098Ok = $false
}

if (-not $p8098Ok) {
    Write-HealLog "ALERTA: Porta 8098 offline ou travada. Auto-recuperando..."
    try {
        $conns = Get-NetTCPConnection -LocalPort 8098 -ErrorAction SilentlyContinue
        foreach ($c in $conns) {
            if ($c.OwningProcess -gt 0) {
                Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
                Write-HealLog "Processo zumbi porta 8098 (PID $($c.OwningProcess)) finalizado."
            }
        }
    } catch {}

    Start-Process -FilePath $nodePath -ArgumentList "`"$daemonScript`"" -WindowStyle Hidden
    Start-Sleep -Seconds 2
    Write-HealLog "Daemon reiniciado com sucesso."
}

# 3. Garante que keep_alive.vbs está em execução
$keepAliveRunning = $false
$vbsProcs = Get-CimInstance Win32_Process -Filter "Name='wscript.exe' or Name='cscript.exe'" -ErrorAction SilentlyContinue
foreach ($p in $vbsProcs) {
    if ($p.CommandLine -like "*keep_alive.vbs*") {
        $keepAliveRunning = $true
        break
    }
}

if (-not $keepAliveRunning) {
    Write-HealLog "ALERTA: keep_alive.vbs não detectado. Iniciando supervisor..."
    Start-Process -FilePath "wscript.exe" -ArgumentList "`"$keepAliveVbs`"" -WindowStyle Hidden
    Write-HealLog "Supervisor keep_alive.vbs iniciado."
}
