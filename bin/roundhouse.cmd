@echo off
rem roundhouse for cmd and PowerShell, which don't read bin\roundhouse's #! line: runs it with bun, with this call's arguments and exit code.
bun "%~dp0roundhouse" %*
exit /b %ERRORLEVEL%
