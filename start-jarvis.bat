@echo off
title J.A.R.V.I.S. Baslatiliyor...
cd /d "%~dp0"
if not exist "node_modules" (
  echo Ilk kurulum paketleri yukleniyor...
  call npm.cmd install
)
call npm.cmd start
