# Only uninstall the marked program tree. Never remove rooms, logs or databases.
[CmdletBinding(SupportsShouldProcess)]
param([string]$TargetDir, [switch]$NoShortcuts)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $TargetDir) {
    $TargetDir = if (Test-Path -LiteralPath (Join-Path $PSScriptRoot '.moyeotalk-install')) { $PSScriptRoot }
                 else { Join-Path $env:LOCALAPPDATA 'Programs\Moyeotalk' }
}
$target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($TargetDir).TrimEnd('\')
if (-not (Test-Path -LiteralPath $target -PathType Container)) { Write-Output '설치된 모여톡을 찾지 못했습니다.'; return }
$resolved = (Resolve-Path -LiteralPath $target).ProviderPath
if ($resolved -ne $target -or $resolved -eq [IO.Path]::GetPathRoot($resolved).TrimEnd('\')) {
    throw '설치 경로를 확인할 수 없습니다.'
}
$marker = Join-Path $resolved '.moyeotalk-install'
if ((Get-Item -Force -LiteralPath $resolved).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw '연결된 폴더는 제거할 수 없습니다.'
}
if (-not (Test-Path -LiteralPath $marker -PathType Leaf) -or (Get-Content -LiteralPath $marker -Raw).Trim() -ne 'Moyeotalk-v1') {
    throw '모여톡 설치 폴더인지 확인할 수 없어 제거를 중단합니다.'
}
if (Get-ChildItem -LiteralPath $resolved -Force -Recurse -Attributes ReparsePoint | Select-Object -First 1) {
    throw '폴더 안에 다른 위치로 연결된 파일이 있어 제거를 중단합니다.'
}
$managed = @('runtime','server','web','node_modules','scripts','package.json','moyeotalk.vbs','uninstall.ps1','.moyeotalk-install')
$helpers = Join-Path $resolved 'scripts'
if ((Test-Path -LiteralPath $helpers) -and (Get-ChildItem -LiteralPath $helpers -Force | Where-Object { $_.PSIsContainer -or $_.Name -ne 'login.mjs' })) {
    throw 'scripts 폴더에 다른 파일이 있어 제거를 중단합니다.'
}
if (Get-ChildItem -LiteralPath $resolved -Force | Where-Object { $_.Name -notin $managed }) {
    throw '설치 폴더에 다른 파일이 있습니다. 개인 파일을 다른 곳으로 옮긴 뒤 다시 시도해 주세요.'
}
if ($env:MOYEOTALK_DATA_DIR) {
    $data = $env:MOYEOTALK_DATA_DIR
    if (-not [IO.Path]::IsPathRooted($data)) { $data = Join-Path $resolved $data }
    if (([IO.Path]::GetFullPath($data).TrimEnd('\') + '\').StartsWith($resolved + '\',[StringComparison]::OrdinalIgnoreCase)) {
        throw '설치 폴더 안에 데이터가 있어 제거를 중단합니다.'
    }
}
if (-not $PSCmdlet.ShouldProcess($resolved,'모여톡 프로그램과 바로가기 제거')) { return }
if (-not $NoShortcuts) {
    $shell = New-Object -ComObject WScript.Shell
    foreach ($location in @('Programs','DesktopDirectory')) {
        $folder = [Environment]::GetFolderPath([Environment+SpecialFolder]$location)
        if (-not $folder) { continue }
        $path = Join-Path $folder '모여톡.lnk'
        if (Test-Path -LiteralPath $path -PathType Leaf) {
            $shortcut = $shell.CreateShortcut($path)
            $launcher = '"{0}"' -f (Join-Path $resolved 'moyeotalk.vbs')
            if ($shortcut.Arguments -eq $launcher -or $shortcut.Arguments.StartsWith($launcher + ' ',[StringComparison]::OrdinalIgnoreCase)) {
                Remove-Item -LiteralPath $path -Force
            }
        }
    }
}
Remove-Item -LiteralPath $resolved -Recurse -Force
Write-Output '모여톡을 제거했습니다. 대화와 작업 파일은 그대로 남아 있습니다.'
