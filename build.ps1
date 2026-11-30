param(
    [switch]$Package
)

$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Src = Join-Path $Root "src"
$IconsDir = Join-Path $Src "icons"
$DistChromium = Join-Path $Root "dist\chromium"
$DistFirefox = Join-Path $Root "dist\firefox"

New-Item -ItemType Directory -Force -Path $IconsDir | Out-Null

function New-NukwebIcon {
    param(
        [int]$Size,
        [string]$OutPath
    )

    Add-Type -AssemblyName System.Drawing

    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)

    $s = [float]$Size
    $pad = $s * 0.06
    $rectSize = $s - ($pad * 2)
    $radius = $s * 0.24

    # Helper rounded rectangle path
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $radius * 2
    $path.AddArc($pad, $pad, $d, $d, 180, 90)
    $path.AddArc($pad + $rectSize - $d, $pad, $d, $d, 270, 90)
    $path.AddArc($pad + $rectSize - $d, $pad + $rectSize - $d, $d, $d, 0, 90)
    $path.AddArc($pad, $pad + $rectSize - $d, $d, $d, 90, 90)
    $path.CloseFigure()

    # Deep matte obsidian Antigravity background tile
    $bgRect = New-Object System.Drawing.RectangleF($pad, $pad, $rectSize, $rectSize)
    $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        $bgRect,
        [System.Drawing.Color]::FromArgb(255, 32, 35, 43),
        [System.Drawing.Color]::FromArgb(255, 15, 17, 22),
        52
    )
    $g.FillPath($bgBrush, $path)

    # Subtle ambient top-right crimson glow behind REC node
    if ($Size -ge 32) {
        $dotCx = [float]($s * 0.71)
        $dotCy = [float]($s * 0.275)
        $auraR = [float]($s * 0.22)
        $auraX = [float]($dotCx - $auraR)
        $auraY = [float]($dotCy - $auraR)
        $auraD = [float]($auraR * 2)
        $auraBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(34, 239, 68, 68))
        $g.FillEllipse($auraBrush, $auraX, $auraY, $auraD, $auraD)
        $auraBrush.Dispose()
    }

    # Subtle specular hairline border
    $borderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(46, 255, 255, 255), [Math]::Max(1.0, $s * 0.028))
    $g.DrawPath($borderPen, $path)

    # Antigravity sculpted geometric "N" monogram (Pearl White -> Ice Blue gradient)
    $sw = [Math]::Max(2.2, $s * 0.14)
    $nPath = New-Object System.Drawing.Drawing2D.GraphicsPath
    $xL = $s * 0.285
    $xR = $s * 0.71
    $yTop = $s * 0.275
    $yBot = $s * 0.725
    $ySplit = $s * 0.515

    $nPath.AddLine($xL, $yBot, $xL, $yTop)
    $nPath.AddLine($xL, $yTop, $xR, $yBot)
    $nPath.AddLine($xR, $yBot, $xR, $ySplit)

    $nBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        $bgRect,
        [System.Drawing.Color]::FromArgb(255, 248, 250, 252),
        [System.Drawing.Color]::FromArgb(255, 168, 199, 250),
        40
    )
    $nPen = New-Object System.Drawing.Pen($nBrush, $sw)
    $nPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $nPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $nPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $g.DrawPath($nPen, $nPath)

    # Floating luminous ruby REC node completing top-right shoulder of "N"
    $recR = [float]([Math]::Max(1.6, $s * 0.095))
    $recX = [float]($xR - $recR)
    $recY = [float]($yTop - $recR)
    $recD = [float]($recR * 2)
    $recRect = [System.Drawing.RectangleF]::new($recX, $recY, $recD, $recD)
    $recBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        $recRect,
        [System.Drawing.Color]::FromArgb(255, 252, 165, 165),
        [System.Drawing.Color]::FromArgb(255, 239, 68, 68),
        55
    )
    $g.FillEllipse($recBrush, $recRect)

    $bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)

    $recBrush.Dispose()
    $nPen.Dispose()
    $nBrush.Dispose()
    $nPath.Dispose()
    $borderPen.Dispose()
    $bgBrush.Dispose()
    $path.Dispose()
    $g.Dispose()
    $bmp.Dispose()
}

Write-Host "Generating Nuk'web icons..."
foreach ($sz in @(16, 32, 48, 128)) {
    New-NukwebIcon -Size $sz -OutPath (Join-Path $IconsDir "icon$sz.png")
}

function Copy-TargetBuild {
    param(
        [string]$DestDir,
        [string]$ManifestName,
        [string[]]$ExcludeDirs
    )

    if (Test-Path $DestDir) {
        Remove-Item -Recurse -Force $DestDir
    }
    New-Item -ItemType Directory -Force -Path $DestDir | Out-Null

    Get-ChildItem -Path $Src -Force | ForEach-Object {
        if ($_.Name -like "manifest.*.json") { return }
        if ($ExcludeDirs -contains $_.Name) { return }
        $target = Join-Path $DestDir $_.Name
        if ($_.PSIsContainer) {
            Copy-Item -Path $_.FullName -Destination $target -Recurse -Force
        } else {
            Copy-Item -Path $_.FullName -Destination $target -Force
        }
    }

    Copy-Item -Path (Join-Path $Src $ManifestName) -Destination (Join-Path $DestDir "manifest.json") -Force
}

Write-Host "Building dist/chromium (Chrome & Brave)..."
Copy-TargetBuild -DestDir $DistChromium -ManifestName "manifest.chromium.json" -ExcludeDirs @()

Write-Host "Building dist/firefox (Mozilla Firefox)..."
Copy-TargetBuild -DestDir $DistFirefox -ManifestName "manifest.firefox.json" -ExcludeDirs @("offscreen")

if ($Package) {
    $PkgDir = Join-Path $Root "dist\packages"
    New-Item -ItemType Directory -Force -Path $PkgDir | Out-Null
    $ChromeZip = Join-Path $PkgDir "nukweb-chromium.zip"
    $FirefoxTempZip = Join-Path $PkgDir "nukweb-firefox.zip"
    $FirefoxXpi = Join-Path $PkgDir "nukweb-firefox.xpi"
    if (Test-Path $ChromeZip) { Remove-Item $ChromeZip -Force }
    if (Test-Path $FirefoxTempZip) { Remove-Item $FirefoxTempZip -Force }
    if (Test-Path $FirefoxXpi) { Remove-Item $FirefoxXpi -Force }
    Compress-Archive -Path (Join-Path $DistChromium "*") -DestinationPath $ChromeZip
    Compress-Archive -Path (Join-Path $DistFirefox "*") -DestinationPath $FirefoxTempZip
    Move-Item -Path $FirefoxTempZip -Destination $FirefoxXpi -Force
    Write-Host "Packaged archives created in $PkgDir"
}

Write-Host "Nuk'web build complete!"
