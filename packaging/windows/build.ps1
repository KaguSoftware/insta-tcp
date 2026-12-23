# Builds insa-url-windows.exe.
#   powershell -ExecutionPolicy Bypass -File packaging\windows\build.ps1
# Needs node, pnpm and uv on PATH; their node.exe and uv.exe go into the installer.
# Output (git-ignored): packaging\out\windows\
[CmdletBinding()]
param(
    [string]$Out = '',
    [int]$TestPort = 0    # build a copy that runs on another port than 3000, for testing
)

$ErrorActionPreference = 'Stop'
$packaging = Split-Path -Parent $PSScriptRoot
$repo = Split-Path -Parent $packaging
if (-not $Out) { $Out = Join-Path $packaging 'out\windows' }
$Out = [IO.Path]::GetFullPath($Out)
$system = Join-Path $env:SystemRoot 'System32'
$node = (Get-Command node.exe).Source
$uv = (Get-Command uv.exe).Source
$versions = Get-Content -Raw (Join-Path $packaging 'shared\versions.json') | ConvertFrom-Json
foreach ($tool in @(@($node, "v$($versions.node)"), @($uv, "uv $($versions.uv)"))) {
    $found = (& $tool[0] --version)
    if (-not "$found".StartsWith($tool[1])) { Write-Warning "Built with $found, the pinned version is $($tool[1])." }
}

$arguments = @((Join-Path $packaging 'shared\payload.mjs'), $Out)
if ($TestPort) { $arguments += @('--test-port', $TestPort) }
& $node @arguments
if ($LASTEXITCODE) { throw 'Building the app failed.' }

$icon = Join-Path $packaging 'icons\insa-url.ico'
$logo = Join-Path $repo 'branding\logo-dark.png'
$payload = Join-Path $Out 'payload'
New-Item -ItemType Directory -Force -Path (Join-Path $payload 'bin') | Out-Null
Copy-Item -LiteralPath $node, $uv -Destination (Join-Path $payload 'bin')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'launch.cmd'), (Join-Path $PSScriptRoot 'uninstall.ps1'),
    (Join-Path $PSScriptRoot 'ui.ps1'), (Join-Path $packaging 'shared\versions.json'), $icon, $logo -Destination $payload

$files = Join-Path $Out 'files'
if (Test-Path -LiteralPath $files) { Remove-Item -LiteralPath $files -Recurse -Force }
New-Item -ItemType Directory -Path $files | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'install.ps1'), (Join-Path $PSScriptRoot 'ui.ps1'), $icon, $logo -Destination $files
& "$system\tar.exe" -a -cf (Join-Path $files 'payload.zip') -C $payload .
if ($LASTEXITCODE) { throw 'Packing failed.' }

# setup.cs with these files inside makes one file that runs on double-click.
$exe = Join-Path $Out 'insa-url-windows.exe'
if (Test-Path -LiteralPath $exe) { Remove-Item -LiteralPath $exe -Force }
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$options = @('/nologo', '/target:winexe', '/platform:x64', '/optimize+', "/out:$exe", "/win32icon:$icon",
    "/win32manifest:$(Join-Path $PSScriptRoot 'setup.manifest')", '/reference:System.Windows.Forms.dll')
foreach ($file in Get-ChildItem -LiteralPath $files -File) { $options += "/resource:$($file.FullName),$($file.Name)" }
& $compiler @options (Join-Path $PSScriptRoot 'setup.cs') | Out-Host
if ($LASTEXITCODE -or -not (Test-Path -LiteralPath $exe)) { throw 'Compiling the setup file failed.' }
'{0}  ({1:N0} MB)' -f $exe, ((Get-Item -LiteralPath $exe).Length / 1MB)
