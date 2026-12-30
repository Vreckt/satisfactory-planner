@echo off
rem Ouvre le planificateur dans le navigateur par defaut. Aucun serveur necessaire.
if not exist "%~dp0dist\index.html" (
  cd /d "%~dp0"
  call npm install && call npm run build
)
start "" "%~dp0dist\index.html"
