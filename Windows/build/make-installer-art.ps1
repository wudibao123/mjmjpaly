Add-Type -AssemblyName System.Drawing

# 中性灰：纯灰阶，不加任何色相
$dark  = [System.Drawing.Color]::FromArgb(20, 20, 20)   # #141414 页面底色
$top   = [System.Drawing.Color]::FromArgb(26, 26, 26)   # #1A1A1A 顶部略亮

function New-Flat([int]$w, [int]$h, [string]$path) {
  $bmp = New-Object System.Drawing.Bitmap $w, $h, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $rect = New-Object System.Drawing.Rectangle 0, 0, $w, $h
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, $top, $dark, 90.0
  $g.FillRectangle($brush, $rect)
  $g.Dispose()
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Bmp)
  $bmp.Dispose()
}

New-Flat 164 314 'D:\我的作品\build\installerWelcome.bmp'
New-Flat 150 57  'D:\我的作品\build\installerHeader.bmp'
Get-ChildItem 'D:\我的作品\build\installer*.bmp' | Select-Object Name, Length | Format-Table -AutoSize | Out-String