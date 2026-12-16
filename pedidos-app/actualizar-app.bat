@echo off
cd /d "%~dp0"
echo Actualizando la app desde GitHub (tu config.json y tus ajustes no se tocan)...
node actualizar.mjs
pause
