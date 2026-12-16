@echo off
echo Version actual de yt-dlp:
yt-dlp --version
echo.
echo Actualizando yt-dlp y Deno (YouTube cambia seguido; hazlo si una cancion no suena)...
winget upgrade --id yt-dlp.yt-dlp
winget upgrade --id DenoLand.Deno
yt-dlp -U
echo.
echo Version nueva:
yt-dlp --version
pause
