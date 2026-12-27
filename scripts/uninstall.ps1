# Uninstall only the marked program tree. Never remove rooms, logs or databases.
[CmdletBinding(SupportsShouldProcess)]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$programs = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Programs'))
$target = [IO.Path]::GetFullPath((Join-Path $programs 'Moyeotalk'))
$marker = Join-Path $target '.moyeotalk-install'
if (-not (Test-Path -LiteralPath $target)) { Write-Output 'Moyeotalk is not installed.'; return }
$resolved = (Resolve-Path -LiteralPath $target).ProviderPath
if ($resolved -ne $target -or (Split-Path -Parent $resolved) -ne $programs -or (Split-Path -Leaf $resolved) -ne 'Moyeotalk') {
    throw 'Unexpected program path.'
}
if ((Get-Item -Force -LiteralPath $resolved).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Program directory is a link.' }
if (-not (Test-Path -LiteralPath $marker -PathType Leaf) -or (Get-Content -LiteralPath $marker -Raw).Trim() -ne 'Moyeotalk-v1') {
    throw 'Moyeotalk install marker not found.'
}
if (Get-ChildItem -LiteralPath $resolved -Force -Recurse -Attributes ReparsePoint | Select-Object -First 1) {
    throw 'Program tree contains links. Uninstall stopped.'
}
$managed = @('server','web','node_modules','package.json','moyeotalk.vbs','uninstall.ps1','.moyeotalk-install')
$unexpected = Get-ChildItem -LiteralPath $resolved -Force | Where-Object { $_.Name -notin $managed }
if ($unexpected) { throw 'Program folder contains other files. Move them out before uninstalling.' }
if ($env:MOYEOTALK_DATA_DIR) {
    $data = [IO.Path]::GetFullPath($env:MOYEOTALK_DATA_DIR).TrimEnd('\') + '\'
    if ($data.StartsWith($resolved + '\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Data is inside the program folder.' }
}
if (-not $PSCmdlet.ShouldProcess($resolved,'Uninstall Moyeotalk and its shortcuts')) { return }
$appName = -join [char[]](0xBAA8,0xC5EC,0xD1A1)
$shell = New-Object -ComObject WScript.Shell
foreach ($location in @('Programs','DesktopDirectory')) {
    $folder = [Environment]::GetFolderPath([Environment+SpecialFolder]$location)
    if (-not $folder) { continue }
    $path = Join-Path $folder "$appName.lnk"
    if (Test-Path -LiteralPath $path -PathType Leaf) {
        $shortcut = $shell.CreateShortcut($path)
        $prefix = '"' + (Join-Path $resolved 'moyeotalk.vbs') + '" '
        if ($shortcut.Arguments.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) {
            Remove-Item -LiteralPath $path -Force
        }
    }
}
Remove-Item -LiteralPath $resolved -Recurse -Force
Write-Output 'Moyeotalk uninstalled. Data retained.'
