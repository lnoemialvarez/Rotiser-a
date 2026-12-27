@echo off
title Roticeria - Caja y Cocina
cd /d "%~dp0"
echo Iniciando sistema de Roticeria...
echo.
start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:3000"
node src/server.js
pause
