@echo off
title J.A.R.V.I.S. Baslatiliyor...
cd /d "%~dp0"
if not exist "node_modules" (
  echo Ilk kurulum paketleri yukleniyor...
  call npm.cmd install
)
if exist "%~dp0rust\target\release\jarvis-desktop.exe" (
  if exist "%~dp0rust\target\release\WebView2Loader.dll" (
    start "" "%~dp0rust\target\release\jarvis-desktop.exe"
    exit /b 0
  )
)
call npm.cmd start
