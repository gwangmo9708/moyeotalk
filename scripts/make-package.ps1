[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'package-common.ps1')
$source = Split-Path -Parent $PSScriptRoot
$target = Join-Path $source 'dist\Moyeotalk-Setup'
Initialize-MoyeotalkTarget $target '.moyeotalk-package' 'Moyeotalk-package-v1'
Copy-MoyeotalkApp $source $target
Copy-MoyeotalkFiles $PSScriptRoot (Join-Path $target 'scripts') @('install.ps1','uninstall.ps1','package-common.ps1','moyeotalk.vbs')
Copy-MoyeotalkFiles $PSScriptRoot $target @('모여톡 설치.cmd')
Write-Host "설치 묶음을 만들었습니다. $target"
Write-Host '이 폴더 전체를 전달하세요. 받는 분은 폴더 안의 "모여톡 설치.cmd"를 두 번 클릭하면 됩니다.'
