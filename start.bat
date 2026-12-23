@echo off
rem Double-click to start insa-url. Installs and builds what is needed first.
setlocal
title insa-url
cd /d "%~dp0"

set "MISSING="
where node >nul 2>nul
if errorlevel 1 call :missing "Node.js 20.9 or newer" "winget install OpenJS.NodeJS.LTS"
where pnpm >nul 2>nul
if not errorlevel 1 goto have_pnpm
where corepack >nul 2>nul
if errorlevel 1 call :missing "pnpm" "npm install -g pnpm@10"
:have_pnpm
where uv >nul 2>nul
if errorlevel 1 call :missing "uv (runs the Python part)" "winget install astral-sh.uv"
where ffmpeg >nul 2>nul
if errorlevel 1 call :missing "ffmpeg" "winget install Gyan.FFmpeg"
where ffprobe >nul 2>nul
if errorlevel 1 call :missing "ffprobe (part of ffmpeg)" "winget install Gyan.FFmpeg"
if defined MISSING goto install_first

set "COREPACK_ENABLE_DOWNLOAD_PROMPT=0"
node scripts\run.mjs launch --open
if errorlevel 1 goto failed
exit /b 0

:missing
set "MISSING=1"
echo.
echo  Missing: %~1
echo  Get it:  %~2
exit /b 0

:install_first
echo.
echo  Install what is listed above, then double-click start.bat again.
echo  If you just installed it, close this window first so Windows sees it.
goto failed

:failed
echo.
pause
exit /b 1
