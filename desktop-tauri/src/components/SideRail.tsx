import { navigationOrder, type NavItem } from "../lib/customization";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { CategoryMeta, MainTab, PinnedTopicRecord, TopicSummary } from "../lib/types";
import { handleTitlebarMouseDown, MAX_PINNED_TOPICS } from "../lib/api";
import { isImeComposingEvent } from "../lib/imeGuard";
import { useUiVisualMode } from "../lib/uiVisualMode";
import { LinDoCategoryBadge, LinDoIcons, LinDoTopicTagChip } from "./LinDoIcons";
import { AvatarWithFlair } from "./SecondaryScreens";

export interface PinnedDrawerAnchorRect {
  left: number;
  width: number;
}

interface SideRailProps {
  collapsed?: boolean;
  chatUnread?: boolean;
  navOrder?: string[];
  currentTab: MainTab;
  isDark: boolean;
  unreadCount: number;
  hasUpdate?: boolean;
  isMacos: boolean;
  cfAttentionNeeded?: boolean;
  connectionPending?: boolean;
  verifyActive?: boolean;
  pinnedTopics?: PinnedTopicRecord[];
  knownTopics?: TopicSummary[];
  categories?: CategoryMeta[];
  getPinnedDrawerAnchorRect?: () => PinnedDrawerAnchorRect | null;
  onOpenPinnedTopic?: (topic: PinnedTopicRecord) => void;
  onUnpinTopic?: (topicId: number) => void;
  onMovePinnedTopic?: (topicId: number, direction: "up" | "down") => void;
  onSelectTab: (tab: MainTab) => void;
  onJumpToLatestMessage?: () => void;
  onOpenSearch?: () => void;
  onPublishClick: () => void;
  onToggleTheme: () => void;
  onTriggerVerify?: () => void;
}

export const SideRail: React.FC<SideRailProps> = ({
  collapsed = false,
  navOrder,
  chatUnread,
  currentTab,
  isDark,
  unreadCount,
  hasUpdate = false,
  isMacos,
  cfAttentionNeeded = false,
  connectionPending = false,
  verifyActive = false,
  pinnedTopics = [],
  knownTopics = [],
  categories = [],
  getPinnedDrawerAnchorRect,
  onOpenPinnedTopic,
  onUnpinTopic,
  onMovePinnedTopic,
  onSelectTab,
  onJumpToLatestMessage,
  onOpenSearch,
  onPublishClick,
  onToggleTheme,
  onTriggerVerify,
}) => {
  const { hideMascot, lightweight } = useUiVisualMode();
  const [pinPopoverOpen, setPinPopoverOpen] = useState(false);
  const [drawerRect, setDrawerRect] = useState<PinnedDrawerAnchorRect>({
    left: isMacos ? 76 : 72,
    width: 420,
  });
  const asideRef = useRef<HTMLElement | null>(null);
  const pinAnchorRef = useRef<HTMLDivElement | null>(null);
  const pinDrawerRef = useRef<HTMLDivElement | null>(null);
  const getAnchorRectRef = useRef(getPinnedDrawerAnchorRect);
  getAnchorRectRef.current = getPinnedDrawerAnchorRect;

  useEffect(() => {
    if (collapsed && pinPopoverOpen) {
      setPinPopoverOpen(false);
    }
  }, [collapsed, pinPopoverOpen]);

  useEffect(() => {
    const el = asideRef.current as (HTMLElement & { inert?: boolean }) | null;
    if (el) {
      el.inert = collapsed;
    }
  }, [collapsed]);

  useEffect(() => {
    if (!pinPopoverOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setPinPopoverOpen(false);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (pinAnchorRef.current?.contains(target)) return;
      if (pinDrawerRef.current?.contains(target)) return;
      setPinPopoverOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("mousedown", onMouseDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("mousedown", onMouseDown, true);
    };
  }, [pinPopoverOpen]);

  useLayoutEffect(() => {
    if (!pinPopoverOpen) return;
    const syncLayout = () => {
      const custom = getAnchorRectRef.current?.();
      if (custom && custom.width > 0) {
        setDrawerRect(custom);
        return;
      }
      if (typeof window === "undefined") return;
      const railW = isMacos ? 76 : 72;
      const vw = window.innerWidth || 1080;
      const avail = Math.max(300, vw - railW);
      setDrawerRect({
        left: railW,
        width: Math.min(440, avail),
      });
    };
    syncLayout();
    window.addEventListener("resize", syncLayout);
    return () => window.removeEventListener("resize", syncLayout);
  }, [pinPopoverOpen, isMacos, currentTab]);

  const knownTopicsById = useMemo(() => {
    const map = new Map<number, TopicSummary>();
    for (const t of knownTopics) {
      map.set(t.id, t);
    }
    return map;
  }, [knownTopics]);

  const categoriesByName = useMemo(() => {
    const map = new Map<string, CategoryMeta>();
    for (const c of categories) {
      if (c.name) map.set(c.name.trim().toLowerCase(), c);
      if (c.displayName) map.set(c.displayName.trim().toLowerCase(), c);
    }
    return map;
  }, [categories]);

  const renderTab = (
    tab: MainTab | "SEARCH",
    label: string,
    iconNode: (selected: boolean) => React.ReactNode,
    badge?: number,
    showDot?: boolean
  ) => {
    const selected = currentTab === tab;
    const isHomeMascot = tab === "HOME" && !hideMascot;
    const badgeText = badge && badge > 0 ? (badge > 99 ? "99+" : String(badge)) : null;

    return (
      <button
        key={tab}
        type="button"
        title={
          tab === "HOME"
            ? "首页（双击回到顶部并刷新）"
            : tab === "SEARCH"
              ? isMacos
                ? "搜索 (⌘K)"
                : "搜索 (Ctrl+K)"
              : tab === "MESSAGES"
                ? "消息（双击定位最新未读，无未读时回到顶部）"
                : undefined
        }
        onDoubleClick={tab === "MESSAGES" && selected ? onJumpToLatestMessage : undefined}
        onClick={() => tab === "SEARCH" ? onOpenSearch?.() : onSelectTab(tab)}
        className={`lindo-no-drag group relative flex ${
          isHomeMascot ? "h-[56px]" : "h-[52px]"
        } w-full items-center justify-center cursor-pointer select-none`}
      >
        {selected && (
          <span
            className="pointer-events-none absolute left-0 top-1/2 h-[22px] w-[3px] -translate-y-1/2 rounded-r-full"
            style={{
              backgroundColor: "var(--brand-gold)",
              boxShadow: lightweight
                ? undefined
                : "0 0 8px color-mix(in srgb, var(--brand-gold) 42%, transparent)",
            }}
          />
        )}
        <div
          className={`lindo-interactive flex ${
            isHomeMascot ? "h-[50px]" : "h-[46px]"
          } w-[54px] flex-col items-center justify-center gap-[3px] ${
            lightweight ? "rounded-[8px]" : "rounded-[11px]"
          }`}
          style={{
            backgroundColor: selected
              ? lightweight
                ? "var(--selected-card-bg)"
                : "color-mix(in srgb, var(--brand-gold) 9%, transparent)"
              : undefined,
          }}
        >
          <div
            className={`relative flex items-center justify-center ${
              isHomeMascot ? "h-[28px] w-[30px]" : "h-[22px] w-[26px]"
            }`}
          >
            <div
              className={`flex items-center justify-center transition-colors duration-150 ${
                isHomeMascot ? "h-[28px] w-[28px]" : "h-[21px] w-[21px]"
              }`}
              style={{
                color: selected ? "var(--brand-gold)" : "var(--ink-secondary)",
                opacity: isHomeMascot ? 1 : selected ? 1 : 0.84,
              }}
            >
              {iconNode(selected)}
            </div>
            {tab === "MESSAGES" && chatUnread && (
              <span
                role="img"
                aria-label="有未读聊天"
                className={`absolute -top-1 ${badgeText ? "-left-1" : "-right-1"} h-2 w-2 rounded-full ${lightweight ? "" : "bg-red-500"}`}
                style={lightweight ? { backgroundColor: "var(--error-fg)" } : undefined}
              />
            )}
            {badgeText ? (
              <span
                className="absolute -top-[4px] -right-[8px] flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-1 text-[9px] font-bold leading-none tabular-nums"
                style={{
                  backgroundColor: "var(--brand-gold)",
                  color: isDark ? "#101217" : "#FFFFFF",
                }}
              >
                {badgeText}
              </span>
            ) : showDot ? (
              <span
                className="absolute -top-[1px] -right-[2px] h-[7px] w-[7px] rounded-full"
                style={{ backgroundColor: "var(--brand-gold)" }}
              />
            ) : null}
          </div>
          <span
            className="text-[10.5px] font-medium leading-tight transition-colors duration-150"
            style={{
              color: selected ? "var(--brand-gold)" : "var(--ink-secondary)",
              opacity: selected ? 1 : 0.86,
            }}
          >
            {label}
          </span>
        </div>
      </button>
    );
  };

  const items: Record<NavItem, React.ReactNode> = {
    HOME: renderTab("HOME", "首页", (selected) =>
      hideMascot ? (
        selected ? <LinDoIcons.HomeSelected size={19.5} /> : <LinDoIcons.Home size={19.5} />
      ) : (
        <img
          src="/brand/lindo-mark.svg"
          alt="首页"
          className="h-[29px] w-[29px] object-contain pointer-events-none"
          style={{ opacity: selected ? 1 : 0.85 }}
        />
      )
    ),

    DISCOVER: renderTab("DISCOVER", "发现", (selected) =>
      selected ? <LinDoIcons.CompassSelected size={19.5} /> : <LinDoIcons.Compass size={19.5} />
    ),

    PUBLISH: <button key="PUBLISH"
      type="button"
      onClick={onPublishClick}
      title="发布新话题"
      className="lindo-no-drag group flex w-full items-center justify-center py-[3px] cursor-pointer select-none"
    >
      <div className="lindo-interactive flex w-[54px] flex-col items-center rounded-[11px] py-[4px]">
        <div
          className="flex h-[36px] w-[36px] items-center justify-center rounded-full transition-colors duration-150"
          style={{
            backgroundColor: "var(--tonal-pill)",
            color: "var(--brand-gold)",
            border: "0.5px solid var(--hairline)",
          }}
        >
          <LinDoIcons.Plus size={18} />
        </div>
        <span
          className="mt-[4px] text-[10.5px] font-medium leading-tight transition-colors duration-150"
          style={{ color: "var(--ink-secondary)" }}
        >
          发布
        </span>
      </div>
    </button>,

    MESSAGES: renderTab(
      "MESSAGES",
      "消息",
      (selected) =>
        selected ? <LinDoIcons.BellSelected size={19.5} /> : <LinDoIcons.Bell size={19.5} />,
      unreadCount
    ),

    SEARCH: renderTab("SEARCH", "搜索", () => <LinDoIcons.Search size={19.5} />),
    PROFILE: renderTab(
      "PROFILE",
      "我的",
      (selected) =>
        selected ? <LinDoIcons.UserSelected size={19.5} /> : <LinDoIcons.User size={19.5} />,
      undefined,
      hasUpdate
    ),
  };

  const railWidth = isMacos ? 76 : 72;

  return (
    <aside
      ref={asideRef}
      id="lindo-side-rail"
      data-testid="lindo-side-rail"
      data-fixed-scale="1"
      data-collapsed={collapsed ? "true" : "false"}
      aria-hidden={collapsed || undefined}
      className={`lindo-glass-rail lindo-hairline-r lindo-side-rail-shell relative z-40 flex h-full shrink-0 overflow-hidden select-none ${
        collapsed ? "pointer-events-none" : ""
      }`}
      style={{
        width: collapsed ? 0 : railWidth,
        opacity: collapsed ? 0 : 1,
        borderRightColor: collapsed ? "transparent" : undefined,
      }}
    >
      <div
        className="lindo-side-rail-inner flex h-full shrink-0 flex-col items-center justify-between"
        style={{
          width: railWidth,
          minWidth: railWidth,
          paddingBottom: 14,
          transform: collapsed ? "translate3d(-16px, 0, 0)" : undefined,
        }}
      >
      <div className="flex w-full flex-col items-center">
        {/* 仅顶部窗口控制栏留白区支持拖拽窗口，绝不拦截下方导航与截图拖选 */}
        <div
          onMouseDown={handleTitlebarMouseDown}
          className="w-full shrink-0"
          style={{ height: isMacos ? 38 : 14 }}
        />

        <div className="flex w-full flex-col items-center gap-[2px]">
          {navigationOrder(navOrder).map((id) => items[id])}

          {/* 固定帖子（内置标品，位于底部明暗切换上方） */}
          <div
            className="my-1.5 h-[0.5px] w-5 rounded-full"
            style={{ backgroundColor: "var(--hairline)" }}
          />
          <div ref={pinAnchorRef} className="relative flex items-center justify-center">
            <button
              type="button"
              data-testid="siderail-pinned-btn"
              onClick={() => setPinPopoverOpen((v) => !v)}
              title={
                pinnedTopics.length > 0
                  ? `固定帖子 (${pinnedTopics.length}/${MAX_PINNED_TOPICS})`
                  : "固定帖子"
              }
              aria-label={
                pinnedTopics.length > 0
                  ? `固定帖子，已固定 ${pinnedTopics.length} 篇`
                  : "固定帖子"
              }
              aria-expanded={pinPopoverOpen}
              className="lindo-no-drag lindo-interactive relative mb-1 flex h-9 w-9 items-center justify-center rounded-full cursor-pointer select-none"
              style={{
                color:
                  pinPopoverOpen || pinnedTopics.length > 0
                    ? "var(--brand-gold)"
                    : "var(--ink-secondary)",
                backgroundColor: pinPopoverOpen
                  ? lightweight
                    ? "var(--selected-card-bg)"
                    : "color-mix(in srgb, var(--brand-gold) 13%, transparent)"
                  : undefined,
                border: pinPopoverOpen
                  ? "0.5px solid color-mix(in srgb, var(--brand-gold) 36%, transparent)"
                  : undefined,
              }}
            >
              {pinPopoverOpen || pinnedTopics.length > 0 ? (
                <LinDoIcons.PinFilled size={17.5} />
              ) : (
                <LinDoIcons.Pin size={17.5} />
              )}
              {pinnedTopics.length > 0 && (
                <span
                  data-testid="siderail-pinned-count"
                  className="pointer-events-none absolute -top-[1px] -right-[2px] flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-1 text-[9px] font-bold leading-none tabular-nums"
                  style={{
                    backgroundColor: "var(--brand-gold)",
                    color: isDark ? "#101217" : "#FFFFFF",
                  }}
                >
                  {pinnedTopics.length}
                </span>
              )}
            </button>

            {pinPopoverOpen &&
              typeof document !== "undefined" &&
              createPortal(
                <>
                  {/* 左侧列表区半透明遮罩（不遮挡右侧阅读区，点击空白即可收起） */}
                  <div
                    data-testid="siderail-pinned-scrim"
                    onClick={() => setPinPopoverOpen(false)}
                    className="fixed top-0 bottom-0 z-40 transition-opacity"
                    style={{
                      left: `${drawerRect.left}px`,
                      width: `${drawerRect.width}px`,
                      backgroundColor: isDark
                        ? "rgba(0, 0, 0, 0.44)"
                        : "rgba(15, 23, 42, 0.18)",
                    }}
                  />
                  {/* 左侧列表底部半屏抽屉 */}
                  <div
                    ref={pinDrawerRef}
                    role="dialog"
                    aria-label="固定帖子"
                    data-testid="siderail-pinned-popover"
                    data-drawer-mode="left-half"
                    className={`lindo-no-drag fixed bottom-0 z-50 flex flex-col overflow-hidden ${
                      lightweight ? "rounded-none" : "rounded-t-[18px]"
                    }`}
                    style={{
                      left: `${drawerRect.left}px`,
                      width: `${drawerRect.width}px`,
                      height: "52vh",
                      minHeight: "280px",
                      maxHeight: "62vh",
                      backgroundColor: lightweight
                        ? "var(--card-surface)"
                        : "color-mix(in srgb, var(--card-surface) 97%, var(--canvas))",
                      backdropFilter: lightweight ? undefined : "blur(20px) saturate(125%)",
                      WebkitBackdropFilter: lightweight ? undefined : "blur(20px) saturate(125%)",
                      borderTop: lightweight ? "1px solid var(--hairline)" : "0.5px solid var(--hairline)",
                      borderLeft: lightweight ? "1px solid var(--hairline)" : "0.5px solid var(--hairline)",
                      borderRight: lightweight ? "1px solid var(--hairline)" : "0.5px solid var(--hairline)",
                      boxShadow: lightweight
                        ? "0 -8px 24px rgba(0, 0, 0, 0.14)"
                        : "0 -14px 40px rgba(0, 0, 0, 0.28)",
                    }}
                  >
                    {!lightweight && (
                      <div className="flex justify-center pt-2 pb-0.5 shrink-0">
                        <span
                          className="h-[3.5px] w-9 rounded-full"
                          style={{ backgroundColor: "var(--hairline)" }}
                        />
                      </div>
                    )}
                    <div
                      className="flex items-center justify-between gap-2 px-4 py-2.5 shrink-0"
                      style={{ borderBottom: "0.5px solid var(--hairline)" }}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span style={{ color: "var(--brand-gold)" }}>
                          <LinDoIcons.PinFilled size={14.5} />
                        </span>
                        <span
                          className="text-[13.5px] font-semibold truncate"
                          style={{ color: "var(--ink-primary)" }}
                        >
                          固定帖子
                        </span>
                        <span
                          className="rounded-full px-1.5 py-[1px] text-[10.5px] font-medium tabular-nums"
                          style={{
                            backgroundColor: "var(--tonal-pill)",
                            color: "var(--ink-secondary)",
                          }}
                        >
                          {pinnedTopics.length}/{MAX_PINNED_TOPICS}
                        </span>
                      </div>
                      <button
                        type="button"
                        data-testid="siderail-pinned-close-btn"
                        onClick={() => setPinPopoverOpen(false)}
                        title="收起固定帖子"
                        aria-label="收起固定帖子"
                        className="lindo-interactive flex h-7 w-7 items-center justify-center rounded-full cursor-pointer"
                        style={{ color: "var(--ink-secondary)" }}
                      >
                        <LinDoIcons.Close size={14} />
                      </button>
                    </div>

                    <div className="lindo-scroll flex-1 overflow-y-auto px-2.5 py-2">
                      {pinnedTopics.length === 0 ? (
                        <div className="flex h-full min-h-[160px] flex-col items-center justify-center gap-2 px-4 text-center">
                          <span
                            className="flex h-10 w-10 items-center justify-center rounded-full"
                            style={{
                              backgroundColor: "var(--subtle-surface)",
                              color: "var(--ink-tertiary)",
                            }}
                          >
                            <LinDoIcons.Pin size={18} />
                          </span>
                          <div
                            className="text-[12.5px] leading-relaxed"
                            style={{ color: "var(--ink-tertiary)" }}
                          >
                            点击帖子右上角图钉即可固定常看话题
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-1.5">
                          {pinnedTopics.map((item, idx) => {
                            const live = knownTopicsById.get(item.topicId);
                            const resolvedTitle = item.title || live?.title || `话题 #${item.topicId}`;
                            const resolvedCategoryName =
                              item.categoryName || live?.categoryName || "";
                            const matchedCat = resolvedCategoryName
                              ? categoriesByName.get(resolvedCategoryName.trim().toLowerCase())
                              : undefined;
                            const resolvedColorHex =
                              item.categoryColorHex ||
                              live?.categoryColorHex ||
                              matchedCat?.colorHex ||
                              "64748B";
                            const resolvedRestricted = Boolean(
                              item.categoryRestricted || matchedCat?.readRestricted
                            );
                            const resolvedTags =
                              item.tags && item.tags.length > 0
                                ? item.tags
                                : live?.tags?.slice(0, 5) || [];
                            const resolvedAuthorUsername =
                              item.authorUsername || live?.originalPoster?.username || "";
                            const resolvedAvatarTemplate =
                              item.authorAvatarTemplate ||
                              live?.originalPoster?.avatarTemplate ||
                              "";
                            const hasAuthorAvatar = Boolean(
                              resolvedAuthorUsername || resolvedAvatarTemplate
                            );

                            return (
                              <div
                                key={item.topicId}
                                data-testid={`siderail-pinned-item-${item.topicId}`}
                                className={`group flex items-start gap-2.5 px-2.5 py-2.5 transition-colors hover:bg-[var(--tonal-pill)] ${
                                  lightweight ? "rounded-none" : "rounded-[12px]"
                                }`}
                                style={{
                                  backgroundColor: "var(--subtle-surface)",
                                  border: "0.5px solid var(--hairline)",
                                }}
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    onOpenPinnedTopic?.(item);
                                    setPinPopoverOpen(false);
                                  }}
                                  className="flex min-w-0 flex-1 items-start gap-2.5 text-left cursor-pointer"
                                  title={resolvedTitle}
                                >
                                  <div className="mt-0.5 shrink-0">
                                    {hasAuthorAvatar ? (
                                      <AvatarWithFlair
                                        username={resolvedAuthorUsername || "L"}
                                        avatarTemplate={resolvedAvatarTemplate}
                                        sizePx={34}
                                      />
                                    ) : (
                                      <span
                                        className="flex h-[34px] w-[34px] items-center justify-center rounded-full"
                                        style={{
                                          backgroundColor: "color-mix(in srgb, var(--brand-gold) 14%, var(--card-surface))",
                                          color: "var(--brand-gold)",
                                        }}
                                      >
                                        <LinDoIcons.PinFilled size={15} />
                                      </span>
                                    )}
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <div
                                      className="line-clamp-2 text-[13px] font-semibold leading-[1.4]"
                                      style={{ color: "var(--ink-primary)" }}
                                    >
                                      {resolvedTitle}
                                    </div>
                                    {(resolvedCategoryName || resolvedTags.length > 0) && (
                                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                        {resolvedCategoryName && (
                                          <LinDoCategoryBadge
                                            name={resolvedCategoryName}
                                            fallbackColor={`#${resolvedColorHex.replace("#", "")}`}
                                            restricted={resolvedRestricted}
                                            iconSize={11.5}
                                            className="text-[11px]"
                                          />
                                        )}
                                        {resolvedTags.slice(0, 4).map((tag) => (
                                          <LinDoTopicTagChip key={tag} tag={tag} compact />
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                </button>

                                <div className="flex shrink-0 items-center gap-0.5 pt-0.5 opacity-75 transition-opacity group-hover:opacity-100">
                                  {onMovePinnedTopic && pinnedTopics.length > 1 && (
                                    <>
                                      <button
                                        type="button"
                                        disabled={idx === 0}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onMovePinnedTopic(item.topicId, "up");
                                        }}
                                        title="上移"
                                        aria-label={`上移 ${resolvedTitle}`}
                                        className="flex h-6 w-6 items-center justify-center rounded-full cursor-pointer disabled:opacity-30 disabled:cursor-default hover:bg-[var(--canvas)]"
                                        style={{ color: "var(--ink-secondary)" }}
                                      >
                                        <LinDoIcons.ChevronUp size={13} />
                                      </button>
                                      <button
                                        type="button"
                                        disabled={idx === pinnedTopics.length - 1}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onMovePinnedTopic(item.topicId, "down");
                                        }}
                                        title="下移"
                                        aria-label={`下移 ${resolvedTitle}`}
                                        className="flex h-6 w-6 items-center justify-center rounded-full cursor-pointer disabled:opacity-30 disabled:cursor-default hover:bg-[var(--canvas)]"
                                        style={{ color: "var(--ink-secondary)" }}
                                      >
                                        <LinDoIcons.ChevronDown size={13} />
                                      </button>
                                    </>
                                  )}
                                  {onUnpinTopic && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onUnpinTopic(item.topicId);
                                      }}
                                      title="取消固定"
                                      aria-label={`取消固定 ${resolvedTitle}`}
                                      className="flex h-6 w-6 items-center justify-center rounded-full cursor-pointer hover:bg-[var(--canvas)]"
                                      style={{ color: "var(--ink-secondary)" }}
                                    >
                                      <LinDoIcons.Close size={13} />
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </>,
                document.body
              )}
          </div>

          <button
            type="button"
            onClick={onToggleTheme}
            title={isDark ? "切换为浅色外观" : "切换为深色外观"}
            className="lindo-no-drag lindo-interactive flex h-9 w-9 items-center justify-center rounded-full"
            style={{ color: "var(--ink-secondary)" }}
          >
            {isDark ? <LinDoIcons.Sun size={18} /> : <LinDoIcons.Moon size={18} />}
          </button>

          {(cfAttentionNeeded || verifyActive || connectionPending) && onTriggerVerify && (
            <button
              type="button"
              data-testid={connectionPending ? "siderail-reconnect" : "siderail-shield-verify"}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onTriggerVerify}
              title={connectionPending ? "重试论坛连接" : verifyActive ? "安全校验中…" : "需要站点安全确认 · 点击验证"}
              aria-label={connectionPending ? "重试论坛连接" : verifyActive ? "安全校验中" : "需要站点安全确认，点击验证"}
              className="lindo-no-drag lindo-interactive relative mt-1.5 flex h-9 w-9 items-center justify-center rounded-full cursor-pointer select-none"
              style={{
                color: "var(--brand-gold)",
                backgroundColor: "color-mix(in srgb, var(--brand-gold) 13%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--brand-gold) 34%, transparent)",
              }}
            >
              {connectionPending ? <LinDoIcons.Refresh size={17.5} /> : <LinDoIcons.ShieldCheck
                size={17.5}
                className={verifyActive ? "animate-pulse" : undefined}
              />}
              {!connectionPending && <span
                className="pointer-events-none absolute top-[5px] right-[5px] h-[6.5px] w-[6.5px] rounded-full animate-pulse"
                style={{
                  backgroundColor: "var(--brand-gold)",
                  boxShadow: "0 0 6px color-mix(in srgb, var(--brand-gold) 65%, transparent)",
                }}
              />}
            </button>
          )}
        </div>
      </div>
      </div>
    </aside>
  );
};
