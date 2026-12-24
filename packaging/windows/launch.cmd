@echo off
rem For shortcuts and taskbar pins made by versions up to 0.1.2: starts the app and closes.
set "ELECTRON_RUN_AS_NODE="
start "" "%~dp0app\insa-url.exe"
