@echo off
setlocal
cd /d "%~dp0"

REM ============================================================
REM  Astrolabe - Replace app icon
REM
REM  From ONE source image, Tauri auto-generates every size/format
REM  (.ico / .icns / PNG set / Store logos) into src-tauri\icons\.
REM  You do NOT need to hand-make each size.
REM
REM  Usage:
REM    - Drag & drop a PNG onto this .bat, or
REM    - update-icon.bat  path\to\icon.png
REM  Source: square PNG, 1024x1024 or larger, transparent recommended.
REM  After generating, rebuild the app (build-release.bat / restart tauri dev).
REM ============================================================

if "%~1"=="" (
    echo Usage: drag a PNG onto this .bat, or:  update-icon.bat path\to\icon.png
    echo        ^(square, 1024x1024+, transparent PNG recommended^)
    echo.
    pause
    exit /b 1
)

echo === Generating app icons from "%~1" ===
echo.
call npx tauri icon "%~1"
if errorlevel 1 (
    echo.
    echo *** ICON GENERATION FAILED ***
    pause
    exit /b 1
)

REM Touch build.rs so the next build re-runs the Windows resource step.
REM Without this, cargo sees no change in build.rs and reuses the cached
REM resource, so the EXE keeps its OLD embedded icon (what Explorer shows)
REM even though src-tauri\icons\ was regenerated. The window icon at runtime
REM is loaded from disk, so it updates immediately either way -- which is
REM exactly what makes this trap easy to miss.
echo.
echo === Touching build.rs so the exe re-embeds the new icon ===
powershell -NoProfile -ExecutionPolicy Bypass -Command "(Get-Item 'src-tauri\build.rs').LastWriteTime = Get-Date"
if errorlevel 1 (
    echo *** WARNING: could not touch src-tauri\build.rs ***
    echo     The exe may keep its old embedded icon. Edit/save build.rs manually,
    echo     or delete src-tauri\target\release\build to force a rebuild.
)

echo.
echo === Done ===
echo Regenerated icons in src-tauri\icons\ and touched build.rs.
echo Now run build-release.bat to embed the new icon into the exe.
echo (Explorer may still cache the old icon -- check a fresh copy of the exe.)
echo.
pause
