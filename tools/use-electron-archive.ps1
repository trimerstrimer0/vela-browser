# Optional offline installation of the Chromium runtime after npm ci.
[CmdletBinding()]
param([Parameter(Mandatory = $true)][string] $ZipFile)
$ErrorActionPreference = 'Stop'
$electron = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../node_modules/electron')).Path
$version = (Get-Content -Raw -LiteralPath (Join-Path $electron 'package.json') | ConvertFrom-Json).version
$key = "electron-v$version-win32-x64.zip"
$expected = (Get-Content -Raw -LiteralPath (Join-Path $electron 'checksums.json') | ConvertFrom-Json).$key
if (!$expected -or (Get-FileHash -Algorithm SHA256 -LiteralPath $ZipFile).Hash -ne $expected) {
    throw "SHA-256 mismatch. Use the official $key release."
}
$dest = Join-Path $electron 'dist'
if (Test-Path -LiteralPath $dest) { throw 'A runtime directory already exists. Start with a fresh npm ci.' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::ExtractToDirectory((Resolve-Path -LiteralPath $ZipFile).Path, $dest)
if (!(Test-Path -LiteralPath (Join-Path $dest 'electron.exe'))) { throw 'Missing electron.exe' }
[IO.File]::WriteAllText((Join-Path $electron 'path.txt'), 'electron.exe', [Text.Encoding]::ASCII)
Write-Output "Electron $version x64 installed from a verified archive."
