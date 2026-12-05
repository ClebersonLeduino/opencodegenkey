@echo off
title HarborTokens Daemon Watchdog
cd /d "%~dp0"
"C:\Program Files\nodejs\node.exe" daemon.mjs
