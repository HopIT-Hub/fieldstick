@echo off
rem Windows launcher. Runs the app in place from the stick; copies nothing.
set "FIELDSTICK_ROOT=%~dp0"
set "ARCH=x64"
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" set "ARCH=arm64"
start "" "%~dp0app\win-%ARCH%\FieldStick.exe" %*
