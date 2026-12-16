# LinDo 官网

Next.js 与 Nextra 构建的官网。首页位于 `app/page.tsx`，用户文档位于 `content/`，变更记录位于 `lib/changelog.ts`。

```sh
npm ci
npm run dev
npm run lint
npm run build
```

`npm run build` 会生成 Pagefind 文档搜索索引。首页从 GitHub Releases 读取正式版、包体大小和下载链接。接口暂不可用时，下载按钮指向发布页。

## 发布官网

[官网](https://lucaslus.github.io/LinDo/) 使用 GitHub Pages。`main` 上的网站改动和成功的客户端发布都会触发 [Publish website](../.github/workflows/website.yml)，重新生成下载链接、更新日志和文档搜索索引。每次构建会从最近 30 条 GitHub Releases 中提取尚未整理的正式版「更新内容」。手写详单优先，补写时请按版本从新到旧排列，保留中间各版。

本地运行 `NEXT_PUBLIC_BASE_PATH=/LinDo npm run build:pages` 可生成相同目录结构的静态文件，产物在 `out/`。

## 界面截图

首页、放大预览、首屏背景和仓库首页共用 `public/shots/v1.1.62/` 中的八张 WebP。截图来自 [Jedilus 的 LinDo 开源主帖](https://linux.do/t/topic/3328943)。桌面图使用 macOS 原生窗口，左侧筛选「开源推广」。Android 图来自 1.1.62（build 188）源码编译的独立调试包，在 API 36 模拟器中以游客身份从「发现 → 本周」打开主帖，分别以手机、折叠内屏和平板尺寸截取浅色和深色界面。

同目录的五张 JPG 是作者提供的原始截图，用于功能文档。分享预览图位于 `public/og.png`，更新时一并修改 `app/layout.tsx` 的图片版本参数。

日常使用 Node.js 22 和 `npm ci` 安装锁定的依赖。运行 `npm run build` 后，可用 `npx playwright install chromium` 和 `npm run test:e2e` 验证截图布局、主题切换和放大操作。

`package.json` 中 `overrides.zod` 固定为 `4.1.12`。升级 Nextra 后，可重新验证文档 Layout 和 Pagefind 索引，再评估是否移除固定版本。
