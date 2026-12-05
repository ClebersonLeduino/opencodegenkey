@echo off
cd /d "%~dp0"
echo Iniciando OAI-Proxy e HarborTokens Daemon em segundo plano...
wscript.exe //nologo "%~dp0launch_background.vbs"
ping 127.0.0.1 -n 2 >nul
echo Concluido! Servicos rodando em segundo plano.
