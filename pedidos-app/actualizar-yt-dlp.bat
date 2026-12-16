@echo off
echo Version actual de yt-dlp:
yt-dlp --version
echo.
echo Actualizando yt-dlp y Deno (YouTube cambia seguido; hazlo si una cancion no suena)...
rem Si yt-dlp se instalo con pip (Python), se actualiza por pip:
python -m pip install -U "yt-dlp[default]" 2>nul || py -m pip install -U "yt-dlp[default]" 2>nul
rem Si se instalo con winget:
winget upgrade --id yt-dlp.yt-dlp 2>nul
winget upgrade --id DenoLand.Deno 2>nul
echo.
echo Version nueva:
yt-dlp --version
deno --version
pause
