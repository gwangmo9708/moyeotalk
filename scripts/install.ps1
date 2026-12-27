[CmdletBinding()]
param(
    [string]$TargetDir = (Join-Path $env:LOCALAPPDATA 'Programs\Moyeotalk'),
    [switch]$NoShortcuts,
    [switch]$NoLaunch
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'package-common.ps1')

$source = Split-Path -Parent $PSScriptRoot
$target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($TargetDir).TrimEnd('\')
if (-not [IO.Path]::IsPathRooted($target) -or $target.Length -le 3 -or $source -eq $target) {
    throw '다른 설치 폴더를 선택해 주세요.'
}
foreach ($folder in @('web','server','node_modules','runtime','scripts')) {
    if (($target + '\').StartsWith((Join-Path $source $folder) + '\',[StringComparison]::OrdinalIgnoreCase)) {
        throw '설치 파일이 들어 있는 폴더 밖에 설치해 주세요.'
    }
}
# Match server/config.js. Relative overrides are resolved from the launcher's working directory.
$dataDir = if ($env:MOYEOTALK_DATA_DIR) {
    if ([IO.Path]::IsPathRooted($env:MOYEOTALK_DATA_DIR)) { [IO.Path]::GetFullPath($env:MOYEOTALK_DATA_DIR) }
    else { [IO.Path]::GetFullPath((Join-Path $target $env:MOYEOTALK_DATA_DIR)) }
} elseif (Test-Path -LiteralPath 'D:\') { 'D:\Data\Moyeotalk' }
else { Join-Path $env:USERPROFILE 'Moyeotalk-Data' }
if (($dataDir.TrimEnd('\') + '\').StartsWith($target + '\',[StringComparison]::OrdinalIgnoreCase)) {
    throw '대화와 작업 파일은 프로그램 설치 폴더 밖에 저장해야 합니다. MOYEOTALK_DATA_DIR 설정을 확인해 주세요.'
}

Write-Host '모여톡을 설치하고 있습니다. 잠시 기다려 주세요.'
Initialize-MoyeotalkTarget $target '.moyeotalk-install' 'Moyeotalk-v1'
Copy-MoyeotalkApp $source $target
Copy-MoyeotalkFiles $PSScriptRoot $target @('moyeotalk.vbs','uninstall.ps1')
foreach ($folder in @('db','logs','rooms','run')) {
    [void][IO.Directory]::CreateDirectory((Join-Path $dataDir $folder))
}

$launcher = Join-Path $target 'moyeotalk.vbs'
$hostExe = Join-Path $env:SystemRoot 'System32\wscript.exe'
if (-not $NoShortcuts) {
    $shell = New-Object -ComObject WScript.Shell
    foreach ($location in @('Programs','DesktopDirectory')) {
        $folder = [Environment]::GetFolderPath([Environment+SpecialFolder]$location)
        if (-not $folder) { throw "바로가기를 만들 폴더가 없습니다. $location" }
        $shortcut = $shell.CreateShortcut((Join-Path $folder '모여톡.lnk'))
        $shortcut.TargetPath = $hostExe
        $shortcut.Arguments = '"{0}"' -f $launcher
        $shortcut.WorkingDirectory = $target
        $shortcut.Description = '모여톡'
        $shortcut.IconLocation = (Join-Path $target 'web\moyeotalk.ico') + ',0'
        $shortcut.Save()
    }
}
Write-Host "모여톡 설치를 마쳤습니다. 프로그램 위치는 $target 입니다."
Write-Host "대화와 작업 파일은 $dataDir 에 저장됩니다."
if (-not $NoShortcuts) { Write-Host '다음부터는 바탕 화면이나 시작 메뉴에서 모여톡을 여세요.' }
if (-not $NoLaunch) {
    Write-Host '모여톡을 엽니다. 화면 안내에 따라 사용할 AI를 준비해 주세요.'
    Start-Process -FilePath $hostExe -ArgumentList ('"{0}"' -f $launcher) -WorkingDirectory $target -WindowStyle Hidden
}
