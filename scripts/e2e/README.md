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
自动验证范围如下

- 发现页三次切换只请求一次热门，保留滚动位置，右栏收起与展开不重取榜单，手动刷新只增加一次查询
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

首次导航遇到挑战或限流即停止。后续依次查登录、首页、普通话题正文、同帖强制重读、聊天频道和未读字段。该流程覆盖浏览器只读 API，原生壳和人工验证需分别验收。缺少用户、需要验证或限流标为 BLOCKED，错误数据标为 FAIL，两者均返回非零退出码。

> 真站点模式**绝不**自动破解或绕过真实 Cloudflare Turnstile 验证码；如测试 Profile 遇真实弹盾，脚本会明确回报 `BLOCKED` 提示重新执行 `auth-bootstrap.mjs`。所有高强度 429 / 弹盾 / 双出口穷举均在本地 Chaos Lab 全自动完成。

---

### 2.3 隔离虚拟机中的真实 TCP 故障

macOS 上使用 Colima、Node 24、Chrome 和 OpenSSL。新建一次性虚拟机，不挂载宿主目录，不切换默认 Docker 上下文，不转发 SSH agent。需要 Ubuntu 内的 Python 3、iproute2、免交互 sudo 和 sch_netem。SSH 只使用指定实验虚拟机的本地配置。在仓库根目录运行以下命令。

```bash
export LINDO_LAB_VM="lindo-lab-$(date +%s)"
colima start "$LINDO_LAB_VM" --vm-type vz --runtime docker --activate=false \
  --ssh-config=false --mount none --port-forwarder none --cpu 2 --memory 2 \
  --disk 10 --root-disk 10 --binfmt=false
(cd desktop-tauri && npm run build)
node --test scripts/test-{android,desktop}-webview-bridge.mjs scripts/e2e/live-smoke.test.mjs
node scripts/e2e/run-netns-e2e.mjs
node scripts/e2e/run-netns-bridges.mjs
```

- Chrome 使用临时空白配置。业务流量通过 SSH 的本地端口进入 Linux 客户端命名空间，经过 veth 和双向 netem，到达服务端命名空间，再通过私有 Unix 套接字回到测试服务。两个命名空间都没有默认外网路由。切换到第二对 veth 时，新 TCP 连接的源地址改变。公网出口和真实 VPN 没有改变。
- `run-netns-e2e` 用五种链路分别执行成功读取、JSON 429、带挑战头的 429、聊天 403。校验请求数和网卡计数。另用构建好的桌面界面，在聊天首读时实际丢弃全部包，核对切换链路并触发两次 online 事件后只补读一次，刷新历史无重复。IPC、登录、服务端数据和浏览器 online 事件受测试控制。默认输出在 `build/e2e-reports/netns/report.json`。
- `run-netns-bridges` 从 Kotlin 和 Rust 源码提取两端请求脚本，仅替换站点地址，使用临时 HTTPS 证书，信任范围限本次测试浏览器中的对应公钥。检查首页、两类 429、聊天 403、验证落到 404、并发写操作被同一次 CSRF 429 阻止，以及 `Retry-After: 0`、`X-RateLimit-Reset: 8` 和正文 12 秒同时出现，共 70 个组合。报告 `bridges.json` 记录状态、两个原始等待头和是否发出操作。原生等待时长和调度由 Kotlin 与 Rust 测试单独检查。404 只验证状态透传，客户端恢复需要另跑 Compose UI 用例。
- 基线、每向 90±15 ms / 2 Mbit、每向 25±5 ms / 2% 随机丢包、每向 40 ms / 256 kbit、第二链路每向 35±5 ms / 1 Mbit。随机丢包的实际命中要看报告的 drops，短请求可能没有丢包。网络隔离与应用状态机测试分别记录，不将预期拦截计作业务成功。

**可选真站只读测试**仅在当前网络本就使用本机 HTTP 代理时，设置 `LINDO_LAB_LOCAL_PROXY_PORT` 为该代理端口，运行 `node scripts/e2e/netns-public-read.mjs`。脚本沿隔离链路和原代理发一次匿名首页 GET，成功并解析出普通话题时才等 5 秒换路读一篇正文。保持 TLS 校验，遇到挑战、限流或错误立即停止。输出只含状态与计数，不复用应用账号或保存正文。此项应单独记录，勿加入自动重试。

完成后仅清理本次新建的实验虚拟机。

```bash
colima stop "$LINDO_LAB_VM"
colima delete --data --force "$LINDO_LAB_VM"
unset LINDO_LAB_VM
```

### 2.4 头像动效回归

`node scripts/e2e/measure-avatar-motion.mjs [旧版本dist目录]` 分别运行相同 15 楼测试帖。检查当前构建的闲置动图、光晕、动图请求均为零，悬停启动一个预览，停留超过 5 秒后停止。跟踪 3 秒 Chrome DrawFrame 事件仅作前后对照。CPU 高峰需结合原生 WebContent 进程与现场日志判读。

---

## 3. Android 真机 / 模拟器集成测试（保留 `.preview` 登录态）

```bash
# 连接真机或启动模拟器后运行（自动保留 do_.linux.lindo.preview 的登录态）
python3 scripts/e2e/run-android-e2e.py

# 如需将真机流量桥接到本地 Chaos Lab 代理端口：
python3 scripts/e2e/run-android-e2e.py --chaos-port 18080
```
报告与截图/日志输出至 `build/e2e-reports/android/`。
