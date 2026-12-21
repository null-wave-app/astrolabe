@echo off
setlocal
cd /d "%~dp0"

REM ============================================================
REM  Astrolabe - Release build (exe only, no installer bundle)
REM
REM  To release a specific version: edit VERSION below, then run this .bat.
REM  Updates app manifests and both lockfiles. Leave VERSION empty to keep the current version.
REM
REM  Output: src-tauri\target\release\astrolabe.exe
REM  Note: a release exe can be built while `tauri dev` (debug) is running.
REM        But close the running RELEASE exe first, or it will be locked.
REM ============================================================

set "VERSION="

echo === Set version: %VERSION% ===
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0set-version.ps1" "%VERSION%"
if errorlevel 1 (
    echo.
    echo *** VERSION UPDATE FAILED ***
    pause
    exit /b 1
)

echo.
echo === Astrolabe release build ===
call npm run build:release
if errorlevel 1 (
    echo.
    echo *** BUILD FAILED ***
    pause
    exit /b 1
)

echo.
echo === Done ===
echo Built: %~dp0src-tauri\target\release\astrolabe.exe
echo.
pause
