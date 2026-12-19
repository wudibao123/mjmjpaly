# 把页面级安装器皮肤注入 electron-builder 的 NSIS 模板（可重复执行，幂等）
#   npm install 后模板会被还原，重跑本脚本即可恢复皮肤
$ErrorActionPreference = 'Stop'

$tplDir  = 'D:\我的作品\node_modules\app-builder-lib\templates\nsis'
$tpl     = Join-Path $tplDir 'installer.nsi'
$skinSrc = 'D:\我的作品\build\installer-skin.nsh'
$skinDst = Join-Path $tplDir 'mjmj-skin.nsh'

if (-not (Test-Path -LiteralPath $tpl)) { throw "找不到模板: $tpl" }

# 1. 皮肤脚本随模板一起放
Copy-Item -LiteralPath $skinSrc -Destination $skinDst -Force

# 2. 在 MUI2 / multiUser 之后、assistedInstaller.nsh（页面定义）之前插入 include
$text = Get-Content -LiteralPath $tpl -Raw -Encoding UTF8
$marker = '!ifndef MJMJ_SKIN_INCLUDED'

if ($text -notmatch [regex]::Escape($marker)) {
  $anchor = '!include "allowOnlyOneInstallerInstance.nsh"'
  if ($text -notmatch [regex]::Escape($anchor)) { throw "模板里找不到锚点: $anchor" }

  $block = @"
$anchor

; --- MJMJ 安装界面皮肤（页面级，必须在页面定义之前 include）---
!ifndef BUILD_UNINSTALLER
  !ifndef MJMJ_SKIN_INCLUDED
    !define MJMJ_SKIN_INCLUDED
    !include "mjmj-skin.nsh"
  !endif
!endif
"@
  $text = $text.Replace($anchor, $block)
  # 必须无 BOM：makensis 用 /INPUTCHARSET UTF8 读脚本，BOM 会被当成非法命令
  [System.IO.File]::WriteAllText($tpl, $text, (New-Object System.Text.UTF8Encoding $false))
  'patched: installer.nsi'
} else {
  'already patched: installer.nsi'
}
"skin -> $skinDst"