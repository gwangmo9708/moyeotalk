# Shared by the offline installer and the packaging script (Windows PowerShell 5.1).
function Initialize-MoyeotalkTarget([string]$Target, [string]$Marker, [string]$Tag) {
    $stamp = Join-Path $Target $Marker
    if (Test-Path -LiteralPath $Target) {
        if ((Get-Item -Force -LiteralPath $Target).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "연결된 폴더에는 복사할 수 없습니다. $Target"
        }
        if (Get-ChildItem -LiteralPath $Target -Force | Select-Object -First 1) {
            if (-not (Test-Path -LiteralPath $stamp -PathType Leaf) -or (Get-Content -LiteralPath $stamp -Raw).Trim() -ne $Tag) {
                throw "다른 파일이 들어 있습니다. 빈 폴더를 선택해 주세요. $Target"
            }
            if (Get-ChildItem -LiteralPath $Target -Force -Recurse -Attributes ReparsePoint | Select-Object -First 1) {
                throw "폴더 안에 다른 위치로 연결된 파일이 있습니다. $Target"
            }
        }
    }
    [void][IO.Directory]::CreateDirectory($Target)
    Set-Content -LiteralPath $stamp -Value $Tag -Encoding ASCII
}

function Copy-MoyeotalkFiles([string]$From, [string]$To, [string[]]$Files) {
    # Skip unchanged files. Never mirror or purge the destination.
    & "$env:SystemRoot\System32\robocopy.exe" $From $To @Files /MT:8 /XJ /R:1 /W:1 /NFL /NDL /NJH /NJS /NP
    if ($LASTEXITCODE -ge 8) { throw "파일 복사에 실패했습니다. 모여톡을 종료하고 다시 시도해 주세요. ($From, 오류 $LASTEXITCODE)" }
}

function Copy-NodeLicense([string]$Node, [string]$Runtime, [bool]$Bundled) {
    $folder = Split-Path -Parent $Node
    # Prefer the vendor distribution's plain LICENSE over an older MSI notice on upgrades.
    foreach ($name in @('LICENSE','LICENSE.rtf','LICENSE.txt','LICENSE.md')) {
        $license = Join-Path $folder $name
        if (Test-Path -LiteralPath $license -PathType Leaf) {
            Copy-Item -LiteralPath $license -Destination $Runtime -Force
            return
        }
    }
    # Node's Windows MSI may only include the license in its setup dialog.
    # Read the matching cached installer offline, without running it.
    if (-not $Bundled) {
        $version = (Get-Item -LiteralPath $Node).VersionInfo.ProductVersion
        $key = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Installer\UserData\S-1-5-18\Products\*\InstallProperties'
        $packages = Get-ItemProperty -Path $key -ErrorAction SilentlyContinue |
            Select-Object DisplayName,DisplayVersion,LocalPackage |
            Where-Object { $_.DisplayName -eq 'Node.js' -and $_.DisplayVersion -eq $version }
        foreach ($package in $packages) {
            if (-not $package.LocalPackage -or -not (Test-Path -LiteralPath $package.LocalPackage -PathType Leaf)) { continue }
            $installer = New-Object -ComObject WindowsInstaller.Installer
            $db = $installer.OpenDatabase($package.LocalPackage, 0)
            $view = $db.OpenView("SELECT * FROM Control WHERE Type='ScrollableText'")
            $view.Execute()
            while ($row = $view.Fetch()) {
                $text = $row.StringData(10)
                if ($text -like '*Node.js is licensed*' -and $text.StartsWith('{\rtf')) {
                    [IO.File]::WriteAllText((Join-Path $Runtime 'LICENSE.rtf'), $text, [Text.Encoding]::ASCII)
                    return
                }
            }
        }
    }
    throw 'Node.js 라이선스를 찾을 수 없습니다. node.exe 옆에 같은 버전의 LICENSE 파일이 있는지 확인해 주세요.'
}

function Find-MoyeotalkVendorNode([string]$Source) {
    $vendor = Join-Path $Source 'vendor'
    if (-not (Test-Path -LiteralPath $vendor -PathType Container)) { return }
    $candidates = foreach ($folder in Get-ChildItem -LiteralPath $vendor -Directory -Filter 'node-*') {
        $file = Join-Path $folder.FullName 'node.exe'
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { continue }
        $version = (Get-Item -LiteralPath $file).VersionInfo.ProductVersion
        if ($version -match '^v?(\d+\.\d+\.\d+)(?:\.\d+)?$' -or $folder.Name -match '^node-v?(\d+\.\d+\.\d+)(?:-|$)') {
            [pscustomobject]@{ Version = [version]$Matches[1]; Path = $file }
        }
    }
    $best = $candidates | Sort-Object Version -Descending | Select-Object -First 1
    if ($best) { return $best.Path }
}

function Copy-MoyeotalkApp([string]$Source, [string]$Target) {
    foreach ($file in @('server\index.js','server\config.js','web\index.html','web\moyeotalk.ico','package.json',
            'node_modules\@anthropic-ai\claude-agent-sdk\package.json','scripts\moyeotalk.vbs','scripts\uninstall.ps1','scripts\login.mjs')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Source $file) -PathType Leaf)) {
            throw "필요한 파일이 없습니다. 설치 폴더 전체의 압축을 풀고 다시 시도해 주세요. ($file)"
        }
    }
    $node = Join-Path $Source 'runtime\node.exe'
    $bundled = Test-Path -LiteralPath $node -PathType Leaf
    if (-not $bundled) {
        if (Test-Path -LiteralPath (Join-Path $Source '.moyeotalk-package')) {
            throw '내장 실행 파일이 없습니다. 설치 폴더 전체의 압축을 풀고 다시 시도해 주세요.'
        }
        $node = Find-MoyeotalkVendorNode $Source
        if ($node) { $bundled = $true }
        else {
            $found = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if (-not $found) { throw '소스에서 설치하려면 Node.js가 필요합니다. 내장 실행 파일이 포함된 모여톡 설치 묶음을 이용하세요.' }
            $node = $found.Source
        }
    }
    & $node --experimental-sqlite --disable-warning=ExperimentalWarning -e "require('node:sqlite'); if (!Promise.withResolvers) process.exit(1)"
    if ($LASTEXITCODE -ne 0) { throw '실행 파일을 확인해 주세요. 모여톡은 Node.js 22.11 이상이 필요합니다.' }
    $runtime = Join-Path $Target 'runtime'
    [void][IO.Directory]::CreateDirectory($runtime)
    Copy-NodeLicense $node $runtime $bundled
    Copy-MoyeotalkFiles (Split-Path -Parent $node) $runtime @('node.exe')
    foreach ($folder in @('server','web','node_modules')) {
        Copy-MoyeotalkFiles (Join-Path $Source $folder) (Join-Path $Target $folder) @('/E')
    }
    Copy-MoyeotalkFiles $Source $Target @('package.json')
    Copy-MoyeotalkFiles (Join-Path $Source 'scripts') (Join-Path $Target 'scripts') @('login.mjs')
}
