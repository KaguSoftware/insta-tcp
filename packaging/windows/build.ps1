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

# IExpress, part of Windows, wraps these files into one that runs on double-click.
$exe = Join-Path $Out 'insa-url-windows.exe'
if (Test-Path -LiteralPath $exe) { Remove-Item -LiteralPath $exe -Force }
$sed = Join-Path $Out 'installer.sed'
@"
[Version]
Class=IEXPRESS
SEDVersion=3
[Options]
PackagePurpose=InstallApp
ShowInstallProgramWindow=1
HideExtractAnimation=0
UseLongFileName=1
InsideCompressed=0
CAB_FixedSize=0
CAB_ResvCodeSigning=0
RebootMode=N
InstallPrompt=
DisplayLicense=
FinishMessage=
TargetName=$exe
FriendlyName=insa-url setup
AppLaunched=powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File install.ps1
PostInstallCmd=<None>
AdminQuietInstCmd=
UserQuietInstCmd=
SourceFiles=SourceFiles
[SourceFiles]
SourceFiles0=$files\
[SourceFiles0]
%FILE0%=
%FILE1%=
%FILE2%=
%FILE3%=
%FILE4%=
[Strings]
FILE0="payload.zip"
FILE1="install.ps1"
FILE2="ui.ps1"
FILE3="insa-url.ico"
FILE4="logo-dark.png"
"@ | Set-Content -LiteralPath $sed -Encoding Default
# IExpress returns at once and reports nothing, so wait for it and look for the file.
Start-Process -FilePath "$system\iexpress.exe" -ArgumentList '/N', '/Q', "`"$sed`"" -Wait
if (-not (Test-Path -LiteralPath $exe)) { throw 'IExpress did not produce the installer.' }
Remove-Item -LiteralPath $sed

# IExpress always gives its own icon, so ours is written into the file afterwards.
Add-Type -Namespace Insa -Name Resources -MemberDefinition @'
[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
public static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
[DllImport("kernel32.dll", SetLastError = true)]
public static extern bool UpdateResource(IntPtr handle, IntPtr type, IntPtr name, ushort language, byte[] data, int size);
[DllImport("kernel32.dll", SetLastError = true)]
public static extern bool EndUpdateResource(IntPtr handle, bool discard);
'@
function Set-ExeIcon($target, $source) {
    $bytes = [IO.File]::ReadAllBytes($source)
    $count = [BitConverter]::ToUInt16($bytes, 4)
    $group = New-Object Collections.Generic.List[byte]
    $group.AddRange([byte[]]$bytes[0..5])
    $handle = [Insa.Resources]::BeginUpdateResource($target, $false)
    if ($handle -eq [IntPtr]::Zero) { throw 'Could not open the installer to add its icon.' }
    for ($index = 0; $index -lt $count; $index++) {
        $entry = 6 + 16 * $index
        $size = [BitConverter]::ToInt32($bytes, $entry + 8)
        $offset = [BitConverter]::ToInt32($bytes, $entry + 12)
        $image = New-Object byte[] $size
        [Array]::Copy($bytes, $offset, $image, 0, $size)
        $id = 200 + $index
        # RT_ICON = 3, language 1033
        if (-not [Insa.Resources]::UpdateResource($handle, [IntPtr]3, [IntPtr]$id, 1033, $image, $size)) { throw 'Could not add an icon.' }
        $group.AddRange([byte[]]$bytes[$entry..($entry + 11)])
        $group.AddRange([BitConverter]::GetBytes([uint16]$id))
    }
    # RT_GROUP_ICON = 14. Explorer shows the group with the lowest number.
    if (-not [Insa.Resources]::UpdateResource($handle, [IntPtr]14, [IntPtr]1, 1033, $group.ToArray(), $group.Count)) { throw 'Could not add the icon.' }
    if (-not [Insa.Resources]::EndUpdateResource($handle, $false)) { throw 'Could not save the icon.' }
}
Set-ExeIcon $exe $icon
'{0}  ({1:N0} MB)' -f $exe, ((Get-Item -LiteralPath $exe).Length / 1MB)
