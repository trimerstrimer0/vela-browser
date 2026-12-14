# Restore the publisher key only on its original Windows account and computer.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string] $Envelope,
    [Parameter(Mandatory = $true)][string] $OutFile
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutFile)
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')).TrimEnd('\') + '\'
if ($target.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Select a protected directory outside the source tree.'
}
$bytes = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $Envelope).Path)
$clear = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
try {
    $stream = [IO.File]::Open($target, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $stream.Write($clear, 0, $clear.Length) } finally { $stream.Dispose() }
} finally {
    [Array]::Clear($clear, 0, $clear.Length)
}
Write-Output 'Publisher key restored. Keep this file private.'
