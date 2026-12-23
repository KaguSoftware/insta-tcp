@echo off
rem Starts the installed app. This file sits in the install folder, beside app\.
setlocal
title insa-url - close this window to stop it
set "ROOT=%~dp0"
set "ROOT=%ROOT:~0,-1%"
if not exist "%ROOT%\app\venv.txt" goto unfinished
set /p VENV=<"%ROOT%\app\venv.txt"
set "INSA_HOME=%ROOT%"
set "INSA_PYTHON=%ROOT%\runtime\%VENV%\Scripts\python.exe"
set "PYTHONPATH="
set "PYTHONHOME="
"%ROOT%\app\bin\node.exe" "%ROOT%\app\scripts\run.mjs" start --open
if errorlevel 1 goto failed
exit /b 0

:unfinished
echo Setup did not finish. Run the insa-url setup file again.
goto wait

:failed
echo.
echo If another copy of insa-url is running, such as a development copy, close it first.

:wait
if not defined INSA_NO_OPEN pause
exit /b 1
