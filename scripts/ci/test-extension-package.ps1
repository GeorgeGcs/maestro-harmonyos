#Requires -Version 7.0
[CmdletBinding()]
param([Parameter(Mandatory)][string]$VsixPath)

$ErrorActionPreference = 'Stop'
$package = Get-Item -LiteralPath $VsixPath
if ($package.PSIsContainer -or $package.Extension -ine '.vsix') { throw 'Provide a built VSIX file.' }
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$unpacked = Join-Path ([IO.Path]::GetTempPath()) ('maestro-vsix-' + [guid]::NewGuid().ToString('N'))
[IO.Compression.ZipFile]::ExtractToDirectory($package.FullName, $unpacked)
$extension = Join-Path $unpacked 'extension'
if (!(Test-Path -LiteralPath (Join-Path $extension 'package.json') -PathType Leaf)) { throw 'The VSIX is missing its extension manifest.' }
Write-Output ('VSIX SHA-256: ' + (Get-FileHash -LiteralPath $package.FullName).Hash.ToLowerInvariant())
& node (Join-Path $root 'packages/vscode/dist/test/runExtension.js') $extension
if ($LASTEXITCODE -ne 0) { throw "Packaged VS Code regression failed with exit code $LASTEXITCODE." }
