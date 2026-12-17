@echo off
rem Stop only the verified local instance after its active work has finished.
setlocal
title Dispatcher - STOP
for %%I in ("%~dp0..") do set "ROOT=%%~fI"
node "%ROOT%\tools\restart-dashboard.mjs" stop
if errorlevel 1 (
  pause
  exit /b 1
)
exit /b 0
