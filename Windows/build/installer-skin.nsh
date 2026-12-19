; ============================================================================
; MJMJ 安装界面：页面级皮肤（必须在 MUI 页面插入之前 include）
;   · 系统亚克力磨砂玻璃（SetWindowCompositionAttribute / ACCENT_ENABLE_ACRYLICBLURBEHIND）
;   · 深色标题栏（DwmSetWindowAttribute 20 / 19）
;   · 胶囊形状按钮（SetWindowRgn + CreateRoundRectRgn，圆角=高度一半）
;   · 中性灰配色：页面底 #141414 / 正文 #E6E6E6（不带任何色相）
;
;   注意：MUI_WELCOMEFINISHPAGE_BITMAP / MUI_HEADERIMAGE / MUI_HEADERIMAGE_BITMAP
;   由 electron-builder 在命令行预先定义（读 build\installerSidebar.bmp 与
;   build\installerHeader.bmp），这里绝不能再 define 一次，否则 NSIS 报重复定义。
;   本文件由 build\patch-nsis-skin.ps1 复制进 app-builder-lib 的 nsis 模板目录
; ============================================================================
!include "LogicLib.nsh"

!define MJMJ_BG "141414"
!define MJMJ_FG "E6E6E6"

; ---------------------------------------------------------------- 窗口皮肤
Function mjmjGlass
  ; 深色标题栏：Win10 1809 是属性 19，20H1 之后是 20，两个都下发，失败不影响安装
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 20, *i 1, i 4) i .r9'
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 19, *i 1, i 4) i .r9'

  ; 系统亚克力：ACCENT_ENABLE_ACRYLICBLURBEHIND，底色 ARGB 0xCC1A1A1A（中性灰）
  System::Call '*(i 4, i 2, i -870704614, i 0) p .r1'
  System::Call '*(i 19, p r1, i 16) p .r2'
  System::Call 'user32::SetWindowCompositionAttribute(p $HWNDPARENT, p r2) i .r9'
  System::Free $r2
  System::Free $r1
FunctionEnd

; ---------------------------------------------------------------- 胶囊按钮
Function mjmjPill
  System::Alloc 16
  Pop $3
  StrCpy $2 0
  ${Do}
    IntOp $2 $2 + 1
    ${If} $2 > 3
      ${ExitDo}
    ${EndIf}
    GetDlgItem $0 $HWNDPARENT $2
    ${If} $0 != 0
      System::Call 'user32::GetClientRect(p r0, p r3)'
      System::Call '*$3(i .r4, i .r5, i .r6, i .r7)'
      ${If} $6 > 0
      ${AndIf} $7 > 0
        IntOp $8 $7 / 2
        System::Call 'gdi32::CreateRoundRectRgn(i 0, i 0, i r6, i r7, i r8, i r8) p .r9'
        System::Call 'user32::SetWindowRgn(p r0, p r9, i 1)'
      ${EndIf}
    ${EndIf}
  ${Loop}
  System::Free $3
FunctionEnd

Function mjmjSkinShow
  Call mjmjGlass
  Call mjmjPill
FunctionEnd

; ---------------------------------------------------------------- 欢迎页
!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "安装 MJMJ"
  !define MUI_WELCOMEPAGE_TITLE_3LINES
  !define MUI_WELCOMEPAGE_TEXT "歌词 PV 播放器。$\r$\n$\r$\n默认装到 D:\MJMJ（尽量避开 C 盘，可以自己改）；$\r$\n十套 PV 歌词形态 + 随心配配色，装完直接能用。"
  !define MUI_BGCOLOR "${MJMJ_BG}"
  !define MUI_TEXTCOLOR "${MJMJ_FG}"
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW mjmjSkinShow
  !insertmacro MUI_PAGE_WELCOME
!macroend

; ---------------------------------------------------------------- 完成页
!macro customFinishPage
  !define MUI_FINISHPAGE_TITLE "装好了"
  !define MUI_FINISHPAGE_TITLE_3LINES
  !define MUI_FINISHPAGE_TEXT "MJMJ 已安装到：$\r$\n$INSTDIR$\r$\n$\r$\n桌面和开始菜单都有快捷方式。打开后展开顶部灵动岛，切到「形态」就能试十套 PV 歌词。"
  !define MUI_FINISHPAGE_TEXT_LARGE
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW mjmjSkinShow
  !insertmacro MUI_PAGE_FINISH
!macroend