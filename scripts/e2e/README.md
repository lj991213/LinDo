# Lindo 自动化 UI / 功能集成测试 & 全网络环境混沌实验室

一套零第三方依赖、跨平台、完全可复现的三层自动化测试体系：

## 1. 全网络环境 × 弹盾 / 429 混沌矩阵（100% 离线全自动）

覆盖 **8 种网络拓扑 × 8 类 Cloudflare / Discourse / 应用故障场景 = 64 个矩阵用例**，外加 **macOS 原生 `WKWebView` Turnstile 子帧实测**（`about:srcdoc` / `blob:null/` / `data:` 放行与 `http://` 严格拦截）以及 **真实构建前端（`desktop-tauri/dist`）的 Headless Chrome UI 集成 + 4 主题截图**：

```bash
# 确保先产出前端构建（或已运行 fast-verify --with-vite-build）
cd desktop-tauri && npm run build && cd ..

# 一键运行完整 8x8 网络矩阵 + macOS WKWebView Turnstile 实测 + Desktop UI 集成
node scripts/network-chaos-lab/run-matrix.mjs
```

报告输出位置：
- 可视化 HTML 报告：`build/e2e-reports/chaos-matrix/report.html`
- 结构化 JSON 报告：`build/e2e-reports/chaos-matrix/report.json`
- 场景与 4 主题截图：`build/e2e-reports/chaos-matrix/screenshots/`

### 覆盖的 8 种网络拓扑 (`scripts/network-chaos-lab/profiles.mjs`)
1. `direct-clean` — 纯净直连 + ECH 智能自动
2. `direct-cgnat-burst` — 运营商 CGNAT 突发限流（`>4 req/10s → CF 429 challenge`）
3. `sys-http-proxy-healthy` — 系统 HTTP/CONNECT 代理（单出口正常）
4. `sys-http-proxy-dead` — 失效/残留系统代理（快速失败不挂死、不误踢登出）
5. `vpn-tun-single-egress` — 本地 VPN / TUN 单出口
6. `split-tunnel-dual-egress` — 分流双出口（API 走 IP-A，`/challenge` 走 IP-B → 确定性复现验证死循环）
7. `side-router-fake-ip` — 旁路由透明代理 Fake-IP（`198.18.0.42`）
8. `degraded-handoff` — 弱网高延迟 + 首包断流切换（GET 重试恢复，POST 绝不重放）

---

## 2. 持久化登录态的 Desktop 功能 / UI 集成测试

### 2.1 离线混沌模式（默认，全自动，零风控风险）
```bash
node scripts/e2e/run-desktop-e2e.mjs --mode=chaos
```
自动验证：
- 首页与帖子加载、阅读滚动锚定
- 回复框附件 403 弹盾 → Lindo 样式提示条 → 验证通过后**自动续传 1 次**且绝不自动发帖 + `html.lindo-composer-open` 性能隔离
- 运行日志导出弹窗（3×2 Lindo 圆角胶囊时间范围选择，零原生 `<select>`）

### 2.2 真实站点模式（一次 Web 登录授权，长期复用登录态）
使用独立隔离的测试 Profile 目录（默认 `~/.lindo-e2e-profile`，可用 `LINDO_E2E_PROFILE_DIR` 覆盖），**完全不碰你日常自用的浏览器和 Lindo 数据**：

```bash
# 第 1 步：拉起独立可见浏览器，登录一次 linux.do（遇到真实站点确认时手动点一下即可）
node scripts/e2e/auth-bootstrap.mjs

# 检查已记住的登录态是否依然有效
node scripts/e2e/auth-bootstrap.mjs --check

# 第 2 步：复用已记住的登录态运行真站点低频只读烟测
node scripts/e2e/run-desktop-e2e.mjs --mode=live

# 需要清理测试登录态时
node scripts/e2e/auth-bootstrap.mjs --reset
```

> 合规边界：真站点模式**绝不**自动破解或绕过真实 Cloudflare Turnstile 验证码；如测试 Profile 遇真实弹盾，脚本会明确回报 `BLOCKED` 提示重新执行 `auth-bootstrap.mjs`。所有高强度 429 / 弹盾 / 双出口穷举均在本地 Chaos Lab 全自动完成。

---

## 3. Android 真机 / 模拟器集成测试（保留 `.preview` 登录态）

```bash
# 连接真机或启动模拟器后运行（自动保留 do_.linux.lindo.preview 的登录态）
python3 scripts/e2e/run-android-e2e.py

# 如需将真机流量桥接到本地 Chaos Lab 代理端口：
python3 scripts/e2e/run-android-e2e.py --chaos-port 18080
```
报告与截图/日志输出至 `build/e2e-reports/android/`。
