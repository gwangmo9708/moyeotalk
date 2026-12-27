# Draws the Moyeotalk icon (same picture as web\icon.svg) and writes web\moyeotalk.ico.
# Run again only if the icon design changes: powershell -ExecutionPolicy Bypass -File scripts\make-icon.ps1
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

function New-RoundedPath([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2
    $path.AddArc($x, $y, $d, $d, 180, 90)
    $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
    $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
    $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

function New-IconPng([int]$size) {
    $bitmap = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bitmap)
    $g.SmoothingMode = 'AntiAlias'
    $g.PixelOffsetMode = 'HighQuality'
    $g.ScaleTransform($size / 64.0, $size / 64.0)   # the drawing below is on a 64 x 64 grid
    $navy = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('#1F2A44'))
    $white = [System.Drawing.Brushes]::White
    $g.FillPath($navy, (New-RoundedPath 0 0 64 64 18))
    $g.FillPath($white, (New-RoundedPath 14 12 36 30 8))
    $tail = [System.Drawing.PointF[]]@((New-Object System.Drawing.PointF 22, 40), (New-Object System.Drawing.PointF 22, 50), (New-Object System.Drawing.PointF 33, 40))
    $g.FillPolygon($white, $tail)
    $dots = @(@(24, '#E36F3D'), @(32, '#12A583'), @(40, '#4C7DF0'))
    foreach ($dot in $dots) {
        $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml($dot[1]))
        $g.FillEllipse($brush, [single]($dot[0] - 4.2), [single](27 - 4.2), [single]8.4, [single]8.4)
        $brush.Dispose()
    }
    $g.Dispose()
    $stream = New-Object System.IO.MemoryStream
    $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
    $bitmap.Dispose()
    return ,$stream.ToArray()
}

# An .ico file is a small directory followed by the pictures; Windows accepts PNG pictures inside it.
$sizes = 16, 24, 32, 48, 64, 256
$pngs = @{}
foreach ($size in $sizes) { $pngs[$size] = New-IconPng $size }
$out = New-Object System.IO.MemoryStream
$writer = New-Object System.IO.BinaryWriter $out
$writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
foreach ($size in $sizes) {
    $edge = if ($size -ge 256) { 0 } else { $size }   # 0 means 256 in this format
    $writer.Write([byte]$edge); $writer.Write([byte]$edge); $writer.Write([byte]0); $writer.Write([byte]0)
    $writer.Write([uint16]1); $writer.Write([uint16]32)
    $writer.Write([uint32]$pngs[$size].Length); $writer.Write([uint32]$offset)
    $offset += $pngs[$size].Length
}
foreach ($size in $sizes) { $writer.Write($pngs[$size]) }
$writer.Flush()
$target = Join-Path (Split-Path -Parent $PSScriptRoot) 'web\moyeotalk.ico'
[System.IO.File]::WriteAllBytes($target, $out.ToArray())
[System.IO.File]::WriteAllBytes((Join-Path (Split-Path -Parent $PSScriptRoot) 'web\icon-256.png'), $pngs[256])
Write-Output "Wrote $target ($($out.Length) bytes)"
