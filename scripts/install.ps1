# Windows PowerShell 5.1+. Run from the source checkout after npm install.
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$source = Split-Path -Parent $PSScriptRoot
$target = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Programs\Moyeotalk'))
$marker = Join-Path $target '.moyeotalk-install'
$appName = -join [char[]](0xBAA8,0xC5EC,0xD1A1)
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
if ($source -eq $target) { throw 'Run install.ps1 from the source checkout.' }
foreach ($file in @('server\index.js','web\index.html','package.json','node_modules','scripts\moyeotalk.vbs','scripts\uninstall.ps1')) {
    if (-not (Test-Path -LiteralPath (Join-Path $source $file))) { throw "Required file missing: $file. Check the checkout and run npm install." }
}
& $node --experimental-sqlite --disable-warning=ExperimentalWarning -e "require('node:sqlite'); if (!Promise.withResolvers) process.exit(1)"
if ($LASTEXITCODE -ne 0) { throw 'Node.js with node:sqlite is required. Use Node 22.11 or newer.' }
if (Test-Path -LiteralPath $target) {
    if ((Get-Item -Force -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Install path is a link.' }
    if (Get-ChildItem -LiteralPath $target -Force | Select-Object -First 1) {
        if (-not (Test-Path -LiteralPath $marker) -or (Get-Content -LiteralPath $marker -Raw).Trim() -ne 'Moyeotalk-v1') {
            throw "Refusing to overwrite an unrelated directory: $target"
        }
        if (Get-ChildItem -LiteralPath $target -Force -Recurse -Attributes ReparsePoint | Select-Object -First 1) {
            throw 'Install tree contains links. Check the existing installation.'
        }
    }
}
$dataDir = if ($env:MOYEOTALK_DATA_DIR) { [IO.Path]::GetFullPath($env:MOYEOTALK_DATA_DIR) } else { 'D:\Data\Moyeotalk' }
if (($dataDir.TrimEnd('\') + '\').StartsWith($target + '\',[StringComparison]::OrdinalIgnoreCase)) {
    throw 'Choose a data directory outside the program directory.'
}
foreach ($folder in @('db','logs','rooms','run')) {
    [void][IO.Directory]::CreateDirectory((Join-Path $dataDir $folder))
}
[void][IO.Directory]::CreateDirectory($target)
Set-Content -LiteralPath $marker -Value 'Moyeotalk-v1' -Encoding ASCII
function Copy-MoyeotalkFiles([string]$From, [string]$To, [string[]]$Files) {
    # Robocopy skips unchanged files. Do not mirror or purge the destination.
    & "$env:SystemRoot\System32\robocopy.exe" $From $To @Files /MT:8 /XJ /R:1 /W:1 /NFL /NDL /NJH /NJS /NP
    if ($LASTEXITCODE -ge 8) { throw "Copy failed: $From (robocopy $LASTEXITCODE)" }
}
foreach ($folder in @('server','web','node_modules')) {
    Copy-MoyeotalkFiles (Join-Path $source $folder) (Join-Path $target $folder) @('/E')
}
Copy-MoyeotalkFiles $source $target @('package.json')
Copy-MoyeotalkFiles $PSScriptRoot $target @('moyeotalk.vbs','uninstall.ps1')
$launcher = Join-Path $target 'moyeotalk.vbs'
$shell = New-Object -ComObject WScript.Shell
foreach ($location in @('Programs','DesktopDirectory')) {
    $folder = [Environment]::GetFolderPath([Environment+SpecialFolder]$location)
    if (-not $folder) { throw "Windows folder not found: $location" }
    $shortcut = $shell.CreateShortcut((Join-Path $folder "$appName.lnk"))
    $shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
    $shortcut.Arguments = '"{0}" "{1}"' -f $launcher,$node
    $shortcut.WorkingDirectory = $target
    $shortcut.Description = 'Moyeotalk'
    $shortcut.IconLocation = (Join-Path $target 'web\moyeotalk.ico') + ',0'
    $shortcut.Save()
}
Write-Output "Installed $appName at $target"
Write-Output "Data: $dataDir"
