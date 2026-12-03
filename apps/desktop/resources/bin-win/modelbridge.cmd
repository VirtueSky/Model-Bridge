@echo off
rem modelbridge CLI shim: runs the bundled ModelBridge.exe in CLI mode (ADR 0005).
"%~dp0..\..\ModelBridge.exe" --cli %*
exit /b %ERRORLEVEL%
