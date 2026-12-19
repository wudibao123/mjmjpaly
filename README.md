# MJMJ

一个网易云音乐第三方客户端：Windows 桌面端（Electron + WebGL 液态玻璃）与 Android 端（原生外壳 + 本地服务 + 同一套 Web 渲染层），两端共用同一份渲染层源码。

```
.
├── index.html     # 官网（单文件，自包含）
├── Windows/       # 桌面端工程（Electron）
└── Android/       # 安卓端工程（Gradle + Java）
```

## 更新公告（2026-12-19）

**新增多平台音源**。服务端加了统一适配层 `Windows/server/providers/`，搜索与播放跟随当前选中的平台，登录哪个平台就走哪个平台的接口：

- **网易云音乐**：App 扫码，登录后可用完整音源（原有方式不变）
- **酷狗音乐**：App 扫码，曲库模式内嵌，无需额外服务
- **汽水音乐**：抖音扫码，只提供未加密音源
- **波点音乐**：App 扫码，曲库来自酷我
- **YouTube Music**：免登录，国内网络需要代理
- **Spotify**：只做曲库检索，播放需官方客户端

**其他更新**

- 新增歌词预览模块 `Windows/renderer/js/lyricpv.js`
- 安装器改为优先安装到 `D:\MJMJ`（无 D 盘时回落 `%LOCALAPPDATA%\Programs\MJMJ`）
- 安装时自动注册 `mjplay` 命令行到用户 PATH，卸载时移除
- 卸载时询问清理范围：是 = 删除登录信息与全部本地数据；否 = 只删登录信息；取消 = 什么都不删
- 新增安装器皮肤（欢迎页、侧栏、页眉位图）
- 安装包更新为最新构建（`MJMJ-Setup-1.0.0.exe`，约 305 MB）

## 快速开始

**桌面端**

```bash
cd Windows
npm install
npm start
```

**安卓端**

```bash
cd Android
powershell -File sync-renderer.ps1   # 同步共用渲染层
gradle assembleRelease
```

详细说明见各目录下的 `README.md`。

## 设计要点

- **液态玻璃**：WebGL shader 实现凹陷、模糊、折射、边缘色差，参数面板可调并保存
- **节奏响应**：WebAudio 分析音频频段与能量，驱动背景与画面的推拉、流动、色相偏移
- **歌词**：KTV 胶囊追光、行级漂移与拖拽、点击跳转播放进度
- **两端同源**：渲染层一次编写，桌面端由 Electron 加载，安卓端由 WebView 加载并复用同一套 JS

## 声明

- 本项目与网易云音乐官方无关，仅作个人学习与技术交流
- 音乐内容版权归网易云音乐及相应权利人所有，请勿用于商业用途
- 仓库不包含任何签名证书、keystore 与账号凭据
- 手机版已永久停更
- 本播放器由「豆包任务模式」生成

## License

GPL-3.0
