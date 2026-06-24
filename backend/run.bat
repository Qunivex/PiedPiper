@echo off
REM Convenience launcher for the PiedPiper backend on Windows.
cd /d "%~dp0"
python server.py %*
