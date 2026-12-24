# Builds insa-url-windows.exe.
#   powershell -ExecutionPolicy Bypass -File packaging\windows\build.ps1
# Needs node, pnpm and uv on PATH; uv.exe goes into the installer, and Electron, which is
# Node.js too, comes from desktop\build.mjs.
# Output (git-ignored): packaging\out\windows\
[CmdletBinding()]
param(
    [string]$Out = ''
)

$ErrorActionPreference = 'Stop'
$packaging = Split-Path -Parent $PSScriptRoot
$repo = Split-Path -Parent $packaging
if (-not $Out) { $Out = Join-Path $packaging 'out\windows' }
$Out = [IO.Path]::GetFullPath($Out)
$system = Join-Path $env:SystemRoot 'System32'
$node = (Get-Command node.exe).Source
$uv = (Get-Command uv.exe).Source
$desktop = Join-Path $repo 'desktop'
$versions = Get-Content -Raw (Join-Path $packaging 'shared\versions.json') | ConvertFrom-Json
$found = (& $uv --version)
if (-not "$found".StartsWith("uv $($versions.uv)")) { Write-Warning "Built with $found, the pinned version is $($versions.uv)." }

& $node (Join-Path $packaging 'shared\payload.mjs') $Out
if ($LASTEXITCODE) { throw 'Building the app failed.' }

# The desktop shell: the window, and the Node.js that everything else runs with.
if (-not (Test-Path -LiteralPath (Join-Path $desktop 'node_modules\@electron\packager'))) {
    # pnpm is a .cmd file; cmd.exe runs it whatever the execution policy says.
    Push-Location $desktop
    try { & "$system\cmd.exe" /c pnpm install --frozen-lockfile } finally { Pop-Location }
    if ($LASTEXITCODE) { throw 'Installing what builds the desktop app failed.' }
}
$shellOut = Join-Path $Out 'shell'
if (Test-Path -LiteralPath $shellOut) { Remove-Item -LiteralPath $shellOut -Recurse -Force }
$shell = & $node (Join-Path $desktop 'build.mjs') $shellOut --platform win32 --arch x64 | Tee-Object -Variable said | Select-Object -Last 1
if ($LASTEXITCODE) { $said | Out-Host; throw 'Building the desktop app failed.' }
if (-not (Test-Path -LiteralPath (Join-Path $shell 'insa-url.exe'))) { throw "No insa-url.exe in $shell" }
# What the shell was given from this computer; the rest of it is Electron as published.
& $node (Join-Path $packaging 'shared\scrub.mjs') (Join-Path $shell 'resources') $Out
if ($LASTEXITCODE) { throw 'The desktop app names folders of this computer.' }

$env:ELECTRON_RUN_AS_NODE = '1'
$inside = & (Join-Path $shell 'insa-url.exe') -p process.versions.node | Select-Object -First 1
Remove-Item Env:ELECTRON_RUN_AS_NODE
if ($inside -ne $versions.node) { Write-Warning "Electron brings Node.js $inside, the pinned version is $($versions.node)." }

$icon = Join-Path $packaging 'icons\insa-url.ico'
$logo = Join-Path $repo 'branding\logo-dark.png'
$payload = Join-Path $Out 'payload'
# Electron's note of its own version would sit where ours is: Windows ignores the case.
Get-ChildItem -LiteralPath $shell | Where-Object { $_.Name -ne 'version' } |
    Copy-Item -Destination $payload -Recurse
New-Item -ItemType Directory -Force -Path (Join-Path $payload 'bin') | Out-Null
Copy-Item -LiteralPath $uv -Destination (Join-Path $payload 'bin')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'launch.cmd'), (Join-Path $PSScriptRoot 'uninstall.ps1'),
    (Join-Path $PSScriptRoot 'ui.ps1'), (Join-Path $packaging 'shared\versions.json'), $icon, $logo -Destination $payload
Remove-Item -LiteralPath $shellOut -Recurse -Force

$files = Join-Path $Out 'files'
if (Test-Path -LiteralPath $files) { Remove-Item -LiteralPath $files -Recurse -Force }
New-Item -ItemType Directory -Path $files | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'install.ps1'), (Join-Path $PSScriptRoot 'ui.ps1'),
    (Join-Path $PSScriptRoot 'pack.cs'), $icon, $logo -Destination $files
$tar = Join-Path $Out 'payload.tar'
& "$system\tar.exe" -cf $tar -C $payload .
if ($LASTEXITCODE) { throw 'Packing failed.' }
Add-Type -Path (Join-Path $PSScriptRoot 'pack.cs')
[InsaPack]::Pack($tar, (Join-Path $files 'payload.lzms'))
Remove-Item -LiteralPath $tar -Force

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
