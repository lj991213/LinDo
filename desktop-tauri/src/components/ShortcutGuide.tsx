export function KeyboardIcon() {
  return (
    <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
      <rect x="2" y="5" width="20" height="14" rx="3" />
      <path d="M5.5 9h.1M9.8 9h.1M14.1 9h.1M18.4 9h.1M5.5 12h.1M9.8 12h.1M14.1 12h.1M18.4 12h.1M8 15.3h8" />
    </svg>
  );
}

type Shortcut = [action: string, keys: string[], hint?: string];

function group(title: string, rows: Shortcut[]) {
  return (
    <div>
      <h3 className="mb-1.5 border-b pb-1.5 text-[12.5px] font-medium"
        style={{ color: "var(--active-chip-text)", borderColor: "var(--hairline)" }}>
        {title}
      </h3>
      <dl>
        {rows.map(([action, keys, hint]) => (
          <div key={action} className="flex min-h-8 items-center justify-between gap-2 py-1">
            <dt className="text-[13px]" style={{ color: "var(--ink-primary)" }}>
              {action}
              {hint && <small className="mt-0.5 block text-[11.5px]" style={{ color: "var(--ink-secondary)" }}>{hint}</small>}
            </dt>
            <dd className="flex shrink-0 items-center gap-1">
              {keys.map(key => key === "或" || key === "/" ? (
                <span key={key} className="text-[11px]" style={{ color: "var(--ink-tertiary)" }}>{key}</span>
              ) : (
                <kbd key={key} title={key === "⌘" ? "Command" : undefined}
                  className="min-w-6 rounded-md border px-1.5 text-center font-sans text-[12px] font-medium leading-[21px]"
                  style={{ color: "var(--ink-primary)", background: "var(--tonal-pill)", borderColor: "var(--hairline)" }}>
                  {key}
                </kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function ShortcutGuide({ platform, keepOpenTopics, mouseSideButtonToggleFeed }: {
  platform: "macOS" | "Windows" | "Linux";
  keepOpenTopics?: boolean;
  mouseSideButtonToggleFeed?: boolean;
}) {
  const mod = platform === "macOS" ? "⌘" : "Ctrl";
  const common: Shortcut[] = [
    ["打开或关闭全站搜索", [mod, "K"]],
    ["新建话题", [mod, "N"]],
    ["刷新列表和当前帖子", [mod, "R"]],
    ["在帖子、私信或反馈中粘贴图片", [mod, "V"]],
    ["关闭搜索或图片预览", ["Esc"]],
  ];
  if (platform === "Linux") common.push(["退出 Lindo", ["Ctrl", "Q"]]);

  return (
    <section aria-label="操作快捷键" className="grid gap-x-10 gap-y-5 py-2"
      style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 304px), 1fr))" }}>
      <div className="space-y-5">
        {group("常用", common)}
        {group("阅读帖子", [
          ["返回上一话题或列表", [mod, "["]],
          ["新标签打开帖子", ["鼠标中键", "或", mod, "点击"], keepOpenTopics ? "多标签模式" : "需在「佬友定制」开启「保留多个打开的帖子」"],
          ["关闭当前标签", [mod, "W"], keepOpenTopics ? "多标签模式" : "需在「佬友定制」开启「保留多个打开的帖子」"],
          ["沉浸阅读模式", ["Ctrl", "Alt", "R"]],
          ["帖内查找", [mod, "F"]],
          ["下一个匹配项", ["Enter"]],
          ["上一个匹配项", ["Shift", "Enter"]],
          ["输入楼层号后跳转", ["Enter"]],
          ["发送短评", ["Enter"]],
        ])}
        {group("首页与消息 · 双栏", [
          ["收起列表或展开阅读栏", [mod, "←"]],
          ["收起阅读栏或展开列表", [mod, "→"]],
          ["展开或收起列表栏", [mod, "\\"], "打开帖子后可收起列表"],
          ["鼠标侧键收起或展开列表栏", ["鼠标返回侧键"], mouseSideButtonToggleFeed ? "打开帖子后可收起列表" : "需在「佬友定制」开启「鼠标返回侧键收起/展开列表」"],
          ["展开或收起阅读栏", [mod, "Shift", "\\"]],
        ])}
        {group("我的", [
          ["提交问题与建议", [mod, "Enter"]],
          ["调整导航或发现页顺序", ["↑", "/", "↓"], "在「佬友定制」选中排序项后使用"],
          ["粘贴登录口令或二维码", [mod, "V"], "在「登录二维码」的「口令 / 识图」中使用"],
        ])}
      </div>
      <div className="space-y-5">
        {group("发帖与回复", [
          ["发布、回复或保存编辑", [mod, "Enter"]],
          ["加粗", [mod, "B"]],
          ["斜体", [mod, "I"]],
          ["引用帖子或插入链接", [mod, "K"]],
          ["为选中文字添加链接", [mod, "V"], "选中单行文字后粘贴网址"],
          ["行内代码或多行代码块", [mod, "E"]],
          ["插入代码块", [mod, "Shift", "C"]],
          ["插入模板（有权限时）", [mod, "Shift", "I"]],
          ["插入日期或时间", [mod, "Shift", "."]],
          ["缩进", ["Tab"]],
          ["取消缩进", ["Shift", "Tab"]],
        ])}
        {group("编辑器 · 候选列表", [
          ["选择上一项 / 下一项", ["↑", "/", "↓"]],
          ["确认选择", ["Enter", "或", "Tab"]],
          ["关闭候选列表", ["Esc"]],
        ])}
        {group("聊天", [
          ["发送消息", ["Enter"]],
          ["换行", ["Shift", "Enter"]],
        ])}
        {group("图片预览", [
          ["上一张 / 下一张", ["←", "/", "→"]],
          ["放大", ["+", "或", "="]],
          ["缩小", ["-"]],
          ["还原并居中", ["0"]],
        ])}
      </div>
    </section>
  );
}
