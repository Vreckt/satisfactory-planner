# Cree le raccourci : Edge (signe par Microsoft) affiche dist/index.html dans une fenetre d'application, avec un profil a part.
# Un .exe maison non signe serait bloque par le Controle intelligent des applications de Windows.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$edge = foreach ($hive in 'HKCU:', 'HKLM:') {
  (Get-ItemProperty "$hive\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe" -ErrorAction SilentlyContinue).'(default)'
}
$edge = @($edge | Where-Object { $_ -and (Test-Path $_) })[0]
if (-not $edge) { throw 'Microsoft Edge est introuvable.' }
$node = @(Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue)[0].Source
if (-not $node) { throw 'Node.js est introuvable.' }
$link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $root 'Planificateur Satisfactory.lnk'))
# Node lance l'assistant qui enregistre les blueprints dans le dossier du jeu, puis Edge (voir pont.mjs).
$link.TargetPath = $node
$link.Arguments = "`"$(Join-Path $PSScriptRoot 'pont.mjs')`" ouvrir `"$edge`""
$link.WindowStyle = 7 # reduite : la console de Node disparait aussitot
$link.IconLocation = (Join-Path $PSScriptRoot 'icon.ico') + ',0'
$link.WorkingDirectory = $root
$link.Description = "Planificateur d'usine Satisfactory"
$link.Save()
Write-Host "Cree : $($link.FullName)"
