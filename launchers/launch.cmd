@echo off
rem Windows launcher. From a drive it runs the app in place and copies nothing.
rem From a network share Windows blocks the app's sandboxed processes (error 18), so the program files
rem (never keys, settings or chats) run from a temporary copy that is deleted on exit (ADR 0022).
setlocal
set "HERE=%~dp0"
set "ARCH=x64"
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" set "ARCH=arm64"
if "%HERE:~0,2%"=="\\" goto network
"%SystemRoot%\System32\net.exe" use %~d0 >nul 2>&1 && goto network
set "FIELDSTICK_ROOT=%HERE%"
start "" "%HERE%app\win-%ARCH%\FieldStick.exe" %*
exit /b

:network
title FieldStick
rem Remove copies left by a crash. A copy that is still running cannot be renamed, so it is left alone.
for /d %%D in ("%TEMP%\FieldStick-app-*") do ren "%%~D" "FieldStick-old-%RANDOM%%RANDOM%" >nul 2>&1
for /d %%D in ("%TEMP%\FieldStick-old-*") do rmdir /s /q "%%~D" >nul 2>&1
set "RUNDIR=%TEMP%\FieldStick-app-%RANDOM%%RANDOM%"
rem pushd gives a \\server\share path a drive letter until popd; many command-line tools need one.
pushd "%HERE%"
if errorlevel 1 goto nodrive
set "FIELDSTICK_ROOT=%CD%"
set "FIELDSTICK_SHARE=%HERE%"
echo FieldStick is on a network share. Copying the program to this computer, please wait...
"%SystemRoot%\System32\robocopy.exe" "%HERE%app\win-%ARCH%" "%RUNDIR%" /E /R:2 /W:2 /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 goto nocopy
echo Running. Keep this window open: it deletes the copy when you quit FieldStick.
start "" /wait "%RUNDIR%\FieldStick.exe" %*
set "RC=%ERRORLEVEL%"
popd
call :clean
exit /b %RC%

:nodrive
echo FieldStick could not connect to %HERE%
pause
exit /b 1

:nocopy
popd
call :clean
echo FieldStick could not copy its program files to "%TEMP%". Check the free space and try again.
pause
exit /b 1

:clean
for /l %%I in (1,1,10) do if exist "%RUNDIR%" call :cleanonce
if exist "%RUNDIR%" echo Could not delete "%RUNDIR%". The next start will try again.
exit /b

:cleanonce
rmdir /s /q "%RUNDIR%" >nul 2>&1
if exist "%RUNDIR%" "%SystemRoot%\System32\ping.exe" -n 2 127.0.0.1 >nul
exit /b
