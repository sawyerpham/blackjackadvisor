@echo off
node "%~dp0tools/edge.js" %*
if errorlevel 1 pause
