<p align="center">
  <img src="website/public/icon-192.png" width="88" height="88" alt="LinDo 图标" />
</p>
<h1 align="center">LinDo</h1>
<p align="center">LINUX DO 第三方客户端，支持 Android、macOS、Windows 和 Linux。</p>
<p align="center">
  <a href="https://lucaslus.github.io/LinDo/">官网</a> ·
  <a href="#下载安装">下载安装</a> ·
  <a href="https://lucaslus.github.io/LinDo/docs/">使用文档</a> ·
  <a href="https://lucaslus.github.io/LinDo/docs/verification/">站点验证</a> ·
  <a href="https://linux.do/">LINUX DO 社区</a>
</p>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/public/shots/v1.1.62/desktop-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="website/public/shots/v1.1.62/desktop-light.webp">
    <img src="website/public/shots/v1.1.62/desktop-light.webp" width="31.4%" alt="macOS 窗口并排显示开源推广列表和 LinDo 开源主帖">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/public/shots/v1.1.62/phone-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="website/public/shots/v1.1.62/phone-light.webp">
    <img src="website/public/shots/v1.1.62/phone-light.webp" width="9.59%" alt="Android 手机竖屏阅读 LinDo 开源主帖">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/public/shots/v1.1.62/fold-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="website/public/shots/v1.1.62/fold-light.webp">
    <img src="website/public/shots/v1.1.62/fold-light.webp" width="20%" alt="折叠屏展开内屏，左侧是话题列表，右侧是 LinDo 开源主帖">
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="website/public/shots/v1.1.62/tablet-dark.webp">
    <source media="(prefers-color-scheme: light)" srcset="website/public/shots/v1.1.62/tablet-light.webp">
    <img src="website/public/shots/v1.1.62/tablet-light.webp" width="33.25%" alt="Android 平板横屏分栏阅读 LinDo 开源主帖">
  </picture>
</p>

<p align="center"><a href="https://linux.do/t/topic/3328943">截图中的话题 · Jedilus 的 LinDo 开源主帖</a></p>

## 下载安装

[![最新正式版](https://img.shields.io/github/v/release/lucaslus/LinDo?label=最新正式版&color=2ea043)](https://github.com/lucaslus/LinDo/releases/latest)　[![开源协议](https://img.shields.io/badge/License-GPL--3.0-blue.svg)](LICENSE)　[官网按系统一键下载](https://lucaslus.github.io/LinDo/#download)　·　[GitHub Releases 最新版](https://github.com/lucaslus/LinDo/releases/latest)　·　[SHA256SUMS.txt](https://github.com/lucaslus/LinDo/releases/latest/download/SHA256SUMS.txt)

| 平台 | 支持格式与架构 | 获取方式 |
| :--- | :--- | :--- |
| **Android** | APK · arm64（Android 7.0+） | [前往最新 Release 下载](https://github.com/lucaslus/LinDo/releases/latest) |
| **Windows** | 安装程序 `-setup.exe` · MSI（x64 / arm64，Win 10/11） | [前往最新 Release 下载](https://github.com/lucaslus/LinDo/releases/latest) |
| **macOS** | Apple Silicon DMG · Intel DMG（macOS 11+） | [前往最新 Release 下载](https://github.com/lucaslus/LinDo/releases/latest) |
| **Linux** | AppImage · DEB · RPM（x86_64 / arm64） | [前往最新 Release 下载](https://github.com/lucaslus/LinDo/releases/latest) |

> [!IMPORTANT]
> **🍎 macOS 首次打开提示「Apple 无法验证“Lindo”是否包含可能危害 Mac 安全的恶意软件」怎么办？**
>
> 由于安装包由公开的 GitHub Actions 自动构建且暂未接入 Apple 付费开发者公证，macOS（尤其是 macOS 15 Sequoia 及以上）首次打开浏览器下载的应用时会弹出安全拦截。**请勿点击「移到废纸篓」**，任选以下一种方式即可正常打开（**仅首次安装需要，后续应用内自动更新不会再弹窗**）：
> 1. **系统设置放行（推荐）**：在弹窗中先点击 **「完成 (Done)」** → 打开 **「系统设置 → 隐私与安全性」** → 滑到底部找到有关 `"Lindo"` 的拦截提示，点击 **「仍要打开」** 即可。
> 2. **终端一行秒开**：将 `Lindo` 拖入「应用程序（Applications）」文件夹后，打开终端执行：
>    ```sh
>    xattr -cr /Applications/Lindo.app
>    ```

Arch Linux / Omarchy 可用仓库内的 [`PKGBUILD`](packaging/arch/PKGBUILD) 本地构建。[分平台安装说明](https://lucaslus.github.io/LinDo/docs/install/)

## 在 LinDo 里逛社区

| 功能 | 用法 |
| --- | --- |
| 阅读与回复 | 回到帖子可以接着上次的位置读。点引用能跳到原楼层，写回复时可以预览 Markdown。草稿保存在本机，登录后也可同步到论坛。 |
| 折叠屏与平板 | 折叠屏合上时用单栏，展开后左边选帖、右边阅读。拖动分隔线可以调宽度，也可以切回单栏。 |
| 聊天与私信 | 在聊天中发送图片和附件，私信可归档或移回收件箱。Android 发送后，最新消息会留在键盘上方。 |
| 跨设备登录 | 在已登录的设备上生成二维码或口令。手机可以扫码，电脑可以导入二维码截图，两端都能粘贴口令。 |
| 原生 Android | 帖子列表、正文和编辑器使用 Kotlin 与 Compose。零度娘的启动图标可以换表情，图标背景可以跟随系统深浅色。 |
| Connect | 从「我的」或「发现」直接打开 Connect 官网，查看当前账号的保级进度和社区权益。 |

## 切网与站点验证

从 Wi-Fi 切到移动网络后，LinDo 会尝试重新加载帖子。遇到 Cloudflare 验证时，点「去验证」，在应用里按页面提示完成即可。如果显示验证已通过、帖子却没加载出来，可以单独重试连接。[站点验证指南](https://lucaslus.github.io/LinDo/docs/verification/)

## 隐私与安装包校验

登录凭证和阅读进度保存在设备上，社区请求直接发往 LINUX DO。LinDo 没有接入遥测 SDK。GitHub Actions 构建的正式安装包附有 `SHA256SUMS.txt`。[网络与隐私](https://lucaslus.github.io/LinDo/docs/security/) · [发布工作流](.github/workflows/release.yml)

## 反馈与参与共创

遇到 Bug、有好点子，或者顺手想改点代码，都非常欢迎。不用拘谨，按下面几条来就行，大家都能省不少沟通成本：

- **报 Bug**：直接提 [Bug 反馈](https://github.com/lucaslus/LinDo/issues/new?template=bug_report.yml)，写清楚用的哪一端、系统和版本号，以及怎么点出来的。如果方便，可以在应用里打开「我的 → 诊断与崩溃日志」导出一份贴上来——日志会自动去掉 Cookie 和 Token，带日志排查比干猜快得多。
- **提建议**：提一个 [功能建议](https://github.com/lucaslus/LinDo/issues/new?template=feature_request.yml)，说一下你平时遇到什么不顺手的地方、希望怎么解决。
- **提 PR 共创**：改小 Bug、修错别字、调样式或者补文档，直接 fork 提 PR 就行；如果是大改动或者新功能，建议先开个 Issue 聊两句确认方向，省得写完合不进去白折腾。提交前顺手跑一下对应端的测试（桌面端 `pnpm test` / `cargo test`，安卓端 `./gradlew :composeApp:testDebugUnitTest`），UI 改动附张截图最好。
- **AI 辅助写的代码**：欢迎用 AI 帮忙提速，只要你自己跑过、看过改动、确认没问题就能提。

| 目录 | 职责 |
| --- | --- |
| [`composeApp/`](composeApp) | Android 客户端、共享业务代码与测试 |
| [`desktop-tauri/`](desktop-tauri) | macOS、Windows、Linux 桌面客户端 |
| [`website/`](website) | 官网和文档 |

<details>
<summary>展开本地构建与调试说明</summary>

### 桌面端（Tauri 2）

使用 Node.js 22+、pnpm 10+ 和 Rust stable。

```sh
cd desktop-tauri
pnpm install
pnpm tauri dev      # 启动本地开发窗口
pnpm tauri build    # 构建对应平台的生产安装包
```

### 跨端回归测试

PR 和主分支推送会运行三套桌面系统的前端测试、Android 单元测试和完整的共享界面测试。macOS 还会验证登录和验证弹窗关闭后，主窗口能否继续跟随系统外观。发布流程也会等这些检查通过后再上传版本。

Ubuntu 26.04 另用系统 WebKitGTK 打开构建产物，检查楼中楼的中文与数字混排、连续切换深浅色，以及搜索后返回原位置。在装有 Docker 的机器上，从仓库根目录运行：

```sh
pnpm --dir desktop-tauri install --frozen-lockfile
pnpm --dir desktop-tauri build
scripts/test-linux-webkit.sh
```

### Android 本地构建

使用 JDK 21 和 Android SDK。下例是 macOS 上 Android Studio 自带的 JDK 路径。

```sh
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"
export PATH="$ANDROID_HOME/platform-tools:$PATH"
./gradlew :composeApp:assembleDebug
./gradlew :composeApp:testDebugUnitTest :composeApp:desktopTest
```

Debug 安装包位于 `composeApp/build/outputs/apk/debug/composeApp-debug.apk`。

### Android 自动预览

```sh
python3 scripts/android-dev.py --device emulator-5554
```

脚本监听共享代码、Android 代码、资源与 Gradle 配置，自动增量构建、`adb install -r` 覆盖安装并重启。保留登录数据，内存中的页面状态会重置。编译失败时保留已安装版本。`--once` 仅部署一次，`--skip-initial` 从监听开始；同一工作区只允许一个实例。macOS 优先使用 Android Studio JBR，其他环境使用 `JAVA_HOME`。

Android Studio 的 [Live Edit](https://developer.android.com/develop/ui/compose/tooling/iterative-development) 可用于支持范围内的 Compose 函数体即时预览；[Compose Hot Reload](https://kotlinlang.org/docs/multiplatform/compose-hot-reload.html) 面向桌面 JVM。

### 零度娘品牌与通用状态

桌面和 Android 在登录、选帖、等待、重试、列表结束及操作成功时显示对应的手绘零度娘。Android 启动图标使用矢量资源。见[品牌素材与导出说明](design/brand-v3/README.md)。

```sh
python3 scripts/generate-brand-vectors.py
```

WebView 使用全屏网页与系统返回键，网站自身的登录、验证及加载页面由网站呈现。

### 自动化 UI 回归

已安装 Debug APK 后运行，无额外 Python 依赖：

```sh
python3 scripts/android-ui-smoke.py --device emulator-5554
```

覆盖欢迎页明暗主题、1.3/1.6 大字体、六种状态、关闭动效、全屏 WebView 与返回、重复释放、断网恢复、列表滚动、网页渲染进程恢复、系统图标加载、富文本结构/链接及 8 个入口的网络失败展示，共 22 项。测试会短暂调整系统字体和网络并在结束时恢复，不清除登录数据，不发送帖子、点赞或私信。结果在 `build/ui-smoke/results.json`，同目录保存截图。

Debug 专属预览（不退出当前账号）：

```sh
adb shell am start -n do_.linux.lindo/.MainActivity --es lindo.preview welcome
adb shell am start -n do_.linux.lindo/.MainActivity --ez lindo.brand_preview true
```

返回正常 App：`adb shell am start -S -n do_.linux.lindo/.MainActivity`。预览 Intent 仅在 debuggable 应用生效。

</details>

## 友情链接

[LINUX DO 社区](https://linux.do/)

## 许可证

LinDo 的项目代码使用 [GNU General Public License v3.0 (GPL-3.0)](LICENSE) 开源协议。LINUX DO 的名称、标志和截图中的社区内容，其权利属于各自权利人。

徽章内置矢量由 LINUX DO 提供的 Font Awesome Free SVG 转换而来。图标 © Fonticons, Inc.，采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 许可。[Font Awesome Free 许可](https://fontawesome.com/license/free)
