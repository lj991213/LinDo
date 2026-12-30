import { createPortal } from "react-dom";
import {
  DESKTOP_UNREAD_BACKOFF_BASE_MS,
  DESKTOP_UNREAD_BACKOFF_MAX_MS,
  DESKTOP_UNREAD_BACKGROUND_POLL_INTERVAL_MS,
  DESKTOP_UNREAD_FOCUS_DELAY_MS,
  DESKTOP_UNREAD_FOCUS_MIN_INTERVAL_MS,
  DESKTOP_UNREAD_POLL_INTERVAL_MS,
  DESKTOP_UNREAD_POLL_LIVE_FALLBACK_INTERVAL_MS,
  localReplySlot,
  mergePostPreservingBadges,
  mergeTopicDetailInPlace,
  normalizeUserPreferences,
  resolveInitialFeedSort,
  sanitizeSplitFraction,
} from "./state/appStateDefaults";
export {
  DESKTOP_UNREAD_BACKOFF_BASE_MS,
  DESKTOP_UNREAD_BACKOFF_MAX_MS,
  DESKTOP_UNREAD_BACKGROUND_POLL_INTERVAL_MS,
  DESKTOP_UNREAD_FOCUS_DELAY_MS,
  DESKTOP_UNREAD_FOCUS_MIN_INTERVAL_MS,
  DESKTOP_UNREAD_POLL_INTERVAL_MS,
  DESKTOP_UNREAD_POLL_LIVE_FALLBACK_INTERVAL_MS,
  mergePostPreservingBadges,
  normalizeDefaultFeedSort,
  resolveInitialFeedSort,
} from "./state/appStateDefaults";
import { useFeedUiSignals } from "./state/feedFilterStore";
import { useSessionStore } from "./state/sessionStore";
import { usePreferencesStore } from "./state/preferencesStore";
import { useLayoutStore } from "./state/layoutStore";
import { useTauriEventBridge } from "./hooks/useTauriEventBridge";
import { usePinnedTopics } from "./hooks/usePinnedTopics";
import { ReadingSyncVerifyPill } from "./components/overlays/ReadingSyncVerifyPill";
import { resolveFeature, guestBoot, readGuestChoice, writeGuestChoice, type Destination, type GuestTarget } from "./lib/guestAndLinks";
import { DiagnosticExportModal, FeatureFrame } from "./components/FeatureControls";
import { ShortcutGuide } from "./components/ShortcutGuide";
import { BetaUpdateConfirmModal } from "./screens/UpdateNotice";
import { chooseResumeFloor, createTopicPositions } from "./lib/topicResume";
import { MascotIllustration } from "./components/MascotIllustration";
import {
  DesktopAppIconProvider,
  normalizeThemeStyle,
  resolveUiVisualMode,
  UiVisualModeProvider,
} from "./lib/uiVisualMode";
import {
  normalizeDesktopAppIcon,
  renderDesktopAppIconPngBase64,
} from "./lib/appIcons";
import { ChatPane, ChatWorkspace } from "./components/ChatWorkspace";
import { CommunityPanel } from "./components/CommunityPanel";
import { recordApp, type CommunityRoute } from "./lib/communityTools";
import { useDirectChatUnread } from "./lib/chatUnread";
import { OpenTopicBar } from "./components/OpenTopicBar";
import { WindowsWindowControls } from "./components/WindowsWindowControls";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useUpdatePrompt } from "./lib/useUpdatePrompt";
import { initialVerificationStatus, verificationStatus } from "./lib/verificationStatus";
import { LinDoIcons } from "./components/LinDoIcons";
import { ensureGlobalImeTracking, isImeComposingEvent, matchesShortcutCode, matchesShortcutKey } from "./lib/imeGuard";
import type {
  CategoryMeta,
  ComposerLaunchRequest,
  CustomTopDateRange,
  DesktopUpdateInfo,
  FeedSort,
  GrantedBadge,
  EchRoutingModePref,
  LatestFeedSubFilter,
  MainTab,
  PinnedTopicRecord,
  PostItemModel,
  ProfileWorkbenchSection,
  ReaderFontFamily,
  ReaderPaperMode,
  ReaderWidthMode,
  SiteWindowRescueEvent,
  TopPeriod,
  TopicDetailModel,
  TopicSummary,
  UpdateProgressPayload,
  UserPreferences,
} from "./lib/types";
import { addAccountWebLoginInRust, clearExpiredNoticeInRust, currentRecoveryEpoch, extractTauriErrorMessage, logoutAccount, markManualRetryIntent, removeSavedAccountInRust, setApiDarkTheme, siteVerify, SiteError, serverRetryDeadline, type InteractiveVerifyOptions, startBrowserOneClickAuth, switchSavedAccount, triggerInteractiveVerifyOnce } from "./lib/session/desktopSessionContext";
import { clearTopicDetailCache, fetchSiteCategories, getCachedCategories, getCachedTopicDetail, putCachedTopicDetail, recordLocalTopicVisit } from "./lib/cache/topicDetailCache";
import { bootstrapApp, checkBetaAppUpdateInRust, deleteLocalDraftInRust, downloadAndInstallUpdateInRust, downloadAndOpenSiteAttachment, fetchPinnedTopicOpMetadata, isSiteAttachmentUrl, MAX_PINNED_TOPICS, normalizePinnedTopicList, openInAppForumPanel, recordReadFloorInRust, savePinnedTopicsInRust, savePreferencesToRust, setDesktopAppIcon, setChatBadgeInRust, setUnreadBadgeInRust } from "./lib/bootstrap";
import { deleteCloudDraft } from "./lib/drafts/api";
import { desktopScreenTrack, flushTopicTimingsNow, pauseAndDropPendingTimings, resumeTimingsAfterVerify } from "./lib/timings/api";
import { resetNotificationReadState, drainPendingMarkReads, getShortCachedUnreadCount, getLatestCachedUnreadNotification, invalidateNotificationShortCache, recordConfirmedTopicFloorForNotifications } from "./lib/notifications/api";
import { evaluateAndNotifyMessages, resetLocalNotificationState } from "./lib/notifications/localSystemNotify";
import { fetchCustomRangeTopTopics, fetchPostsByIds, fetchTopicDetail, fetchTopicFeed, fetchUserBadges, readCachedUserBadges, refreshCurrentUserSession, seedForumBadges } from "./lib/topics/api";
import { hasViewerParticipatedInTopic, isLotteryTopicTags } from "./lib/mappers/discourseMappers";
import { openOrCreateDirectMessageChannel } from "./lib/posts/api";
import { subscribeForumBadges, getForumBadges } from "./lib/notifications/forumBadges";
import {
  applyPaletteToDocument,
  normalizeColorSchemePreset,
  performSmoothThemeSwitch,
} from "./lib/palette";
import {
  DEFAULT_GUEST_LOGIN_PROMPT,
  MESSAGES_GUEST_LOGIN_PROMPT,
  PROFILE_GUEST_LOGIN_PROMPT,
  buildExpiredSessionGuestPrompt,
  resolveAccountManagementTarget,
  resolveRestrictedCategorySelection,
} from "./lib/guestLoginFlow";
import { extractPostReplyPreview, isCompactForumPanelUrl, parseInternalTopicLink } from "./lib/cooked";
import { applyTopicFilterResult } from "./lib/topicTransition";
import {
  type InlineReplyJumpTarget,
  mergePublishedTailPosts,
  planPostReplyUpdate,
  resolveFallbackReplyTailFloor,
} from "./lib/postReplyJump";
import {
  type PendingFeedSnapshot,
  computeMaxTopicId,
  countEffectivePendingTopics,
  createEmptyPendingFeedSnapshot,
  evaluatePendingFeedPoll,
  resolvePendingFeedApply,
} from "./lib/pendingFeedState";
import {
  ProfileDraftPreviewPane,
  ProfileWorkbenchPane,
  type ActivitySubFilter,
  type ProfileDraftPreviewItem,
} from "./components/ProfileWorkbench";
import { diagLog, recordBreadcrumb, setUiSettingsCollector } from "./lib/diagnostics";
import {
  isWindowActive,
  setModalMotionPaused,
  setWindowFocusedState,
} from "./lib/scrollActivity";
import { discourseMessageBus } from "./lib/messageBus";
import { SideRail } from "./components/SideRail";
import { HomeFeedPane } from "./components/HomeFeedPane";
import { TopicReaderPane } from "./components/TopicReaderPane";
import { ComposerModal } from "./components/ComposerModal";
import { EnhancedReadingModal, type EnhancedReadingHandle, type EnhancedReadingSnapshot } from "./components/EnhancedReadingModal";
import {
  FloatingRefreshButton,
  clampFloatingRefreshYRatio,
  normalizeFloatingRefreshEdge,
} from "./components/FloatingRefreshButton";
import { AuthModal, ConfirmDialog, GuestLoginGuideModal, QrLoginModal } from "./screens/AuthModals";
import { BadgeDetailModal } from "./screens/BadgeDetailModal";
import { DesktopUpdateModal, DesktopUpdateNotice, SiteBadgesModal } from "./screens/UpdateNotice";
import { createDiscoverSession, DiscoverView } from "./screens/DiscoverScreen";
import { GlobalSearchModal } from "./screens/SearchScreen";
import { ImageLightboxModal, PublicUserCardModal } from "./screens/UserAndMediaModals";
import { MessagesView } from "./screens/MessagesScreen";
import { ProfileSettingsView } from "./screens/ProfileScreen";
import { WelcomeLoginScreen } from "./screens/WelcomeLoginScreen";
import { NetworkRoutingSetting, VisualStyleChoices } from "./screens/SettingsScreen";

interface OpenTopicView {
  detail: TopicDetailModel;
  onlyOp: boolean;
  summaryFilter: boolean;
  scrollTop?: number;
}

type FeedReadRecovery = "idle" | "blocked" | "ready";

export const App: React.FC = () => {
  const {
    bootstrapped, setBootstrapped, platform, setPlatform, isAuthorized, setIsAuthorized,
    isGuestMode, setIsGuestMode, currentUser, setCurrentUser, expiredUsername, setExpiredUsername,
    loginHint, setLoginHint, savedAccounts, setSavedAccounts, showAuthModal, setShowAuthModal,
    authModalStartAdding, setAuthModalStartAdding, showQrLoginModal, setShowQrLoginModal,
    authCompleting, setAuthCompleting, switchingBusy, setSwitchingBusy, showLogoutConfirm,
    setShowLogoutConfirm, cfAttentionDismissed, setCfAttentionDismissed,
    setReadingSyncVerifyNeeded, setReadingSyncDismissed,
  } = useSessionStore();
  const {
    preferences, setPreferences, readFloors, setReadFloors, drafts, setDrafts,
    pinnedTopics, setPinnedTopics, systemPrefersDark, setSystemPrefersDark,
  } = usePreferencesStore();
  const {
    windowWidth, setWindowWidth, narrowShowingReader, setNarrowShowingReader,
    sidebarCollapsed, setSidebarCollapsed, homeTopHeaderCollapsed, setHomeTopHeaderCollapsed,
    feedCollapsedState, setFeedCollapsed, chatOpen, setChatOpen, chatCollapsed, setChatCollapsed,
    homeReaderCollapsed, setHomeReaderCollapsed, msgReaderCollapsed, setMsgReaderCollapsed,
    profileReaderCollapsed, setProfileReaderCollapsed, isDraggingSplit, setIsDraggingSplit,
    showCloseAllTabsConfirm, setShowCloseAllTabsConfirm, showSiteBadgesModal, setShowSiteBadgesModal,
  } = useLayoutStore();
  const {
    signals: uiSignals,
    requestNotifRefresh,
    requestMessagesTabTap,
    requestDiscoverManualRefresh,
    requestMessageJump,
    requestMessagesManualRefresh,
    requestTargetJump,
    requestFilterSettled,
    requestMsgJump,
    requestMsgFilterSettled,
    requestPmRefresh,
    requestProfileReset,
    requestProfileWorkbenchActivity,
    markDraftDeleted,
    requestHomeFeedScrollToTop,
  } = useFeedUiSignals();
  // Keep referential stability across re-renders so ProfileScreen's deleted-draft effect
  // only runs when a real new delete event arrives (never on unrelated App re-renders).
  const externalDeletedDraftNonce = useMemo(
    () =>
      uiSignals.profileDeletedDraftEvent
        ? {
            nonce: uiSignals.profileDeletedDraftEvent.seq,
            key: uiSignals.profileDeletedDraftEvent.key,
          }
        : null,
    [uiSignals.profileDeletedDraftEvent]
  );
  const isAuthorizedRef = useRef(isAuthorized);
  isAuthorizedRef.current = isAuthorized;
  const [feature, setFeature] = useState<Destination>();
  const guestTarget = useRef<GuestTarget | undefined>(undefined);
  const [resumeAfterLogin, setResumeAfterLogin] = useState<GuestTarget>();
  const previousAuth = useRef<boolean | undefined>(undefined);
  const bootSerial = useRef(0);
  const suggestedLoginUser = isAuthorized && loginHint === "visible" ? currentUser?.username : null;
  const loginNoticeUser = isAuthorized ? suggestedLoginUser : expiredUsername;
  useEffect(() => {
    if (suggestedLoginUser) {
      diagLog("INFO", "AUTH", "SessionCheck", "会话接口返回游客身份，已显示重新登录入口并保留本地账号");
    }
  }, [suggestedLoginUser]);
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const pinnedTopicsRef = useRef<PinnedTopicRecord[]>([]);
  pinnedTopicsRef.current = pinnedTopics;
  const attemptedPinOpHealIdsRef = useRef<Set<number>>(new Set());
  const pinnedTopicIdSet = useMemo(
    () => new Set(pinnedTopics.map((item) => item.topicId)),
    [pinnedTopics]
  );
  const { notifications, privateMessages } = React.useSyncExternalStore(subscribeForumBadges, getForumBadges);
  const unreadCount = notifications + privateMessages;
  const [discoverRefreshState, setDiscoverRefreshState] = useState({ loading: false, failed: false });
  const [messagesRefreshState, setMessagesRefreshState] = useState({ loading: false, failed: false });
  const unreadSyncInFlightRef = useRef(false);
  const pendingForcedUnreadSyncRef = useRef(false);
  const lastUnreadSyncAtRef = useRef(0);
  const unreadSyncConsecutiveFailuresRef = useRef(0);
  const unreadSyncRetryAtRef = useRef(0);
  const unreadSyncServerRetryAtRef = useRef(0);
  const unreadSyncServerRetryOwnerRef = useRef("");
  const lastMessageBusUserIdRef = useRef<number | null>(null);
  const latestPushNotifRef = useRef<{
    owner: string;
    id: number;
    actor: string;
    title: string;
    seq: number;
  } | null>(null);
  const [pushNotifSeq, setPushNotifSeq] = useState(0);
  const lastEvaluatedPushSeqRef = useRef(0);
  const lastSyncedForumBadgeRef = useRef<{ owner: string; count: number } | null>(null);

  // Layout & navigation
  const [currentTab, setCurrentTab] = useState<MainTab>("HOME");

  // Feed state — initialized immediately with canonical Chinese categories so "Develop" NEVER flashes!
  const [categories, setCategories] = useState<CategoryMeta[]>(() => getCachedCategories());
  const categoriesRef = useRef(categories);
  categoriesRef.current = categories;
  const [currentSort, setCurrentSort] = useState<FeedSort>("latest");
  const [latestSubFilter, setLatestSubFilter] = useState<LatestFeedSubFilter>("activity");
  const latestFeedOrder: "created" | undefined =
    currentSort === "latest" && latestSubFilter !== "activity" ? "created" : undefined;
  const [topPeriod, setTopPeriod] = useState<TopPeriod>("daily");
  const [customTopUiOpen, setCustomTopUiOpen] = useState(false);
  const [customTopAppliedRange, setCustomTopAppliedRange] = useState<CustomTopDateRange | null>(null);
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(null);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [topics, setTopics] = useState<TopicSummary[]>([]);
  const [baselineMaxTopicId, setBaselineMaxTopicId] = useState(0);
  const baselineMaxTopicIdRef = useRef(0);
  baselineMaxTopicIdRef.current = baselineMaxTopicId;
  const [feedPage, setFeedPage] = useState(0);
  const [hasMoreTopics, setHasMoreTopics] = useState(true);
  const [feedLoading, setFeedLoading] = useState(false);
  const [loadingMoreTopics, setLoadingMoreTopics] = useState(false);
  const manualVerifyInFlight = useRef(false);
  const verificationBlocked = useRef<{
    feed: FeedReadRecovery; more: FeedReadRecovery; reader: boolean; message: boolean;
  }>({ feed: "idle", more: "idle", reader: false, message: false });
  const [feedError, setFeedError] = useState<string | null>(null);
  const [homeReadyAccount, setHomeReadyAccount] = useState<string>();
  const [feedErrorIsChallenge429, setFeedErrorIsChallenge429] = useState(false);
  const [feedRetryAt, setFeedRetryAt] = useState(0);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [loadMoreErrorIsChallenge429, setLoadMoreErrorIsChallenge429] = useState(false);
  const [loadMoreRetryAt, setLoadMoreRetryAt] = useState(0);
  const [pendingFeed, setPendingFeed] = useState<PendingFeedSnapshot<TopicSummary>>(() =>
    createEmptyPendingFeedSnapshot()
  );
  const pendingFeedRef = useRef(pendingFeed);
  pendingFeedRef.current = pendingFeed;
  const feedGenerationRef = useRef(0);
  const pendingNewTopicsOnlyActive =
    currentSort === "latest" && preferences.pendingFeedNewTopicsOnly === true;
  const pendingNewCount = useMemo(
    () =>
      currentSort === "latest" && latestSubFilter !== "activity"
        ? 0
        : countEffectivePendingTopics(pendingFeed, topics, {
            newTopicsOnly: pendingNewTopicsOnlyActive,
            baselineMaxTopicId,
          }),
    [pendingFeed, topics, pendingNewTopicsOnlyActive, baselineMaxTopicId, currentSort, latestSubFilter]
  );

  // Home topic reader state
  const [activeSummary, setActiveSummary] = useState<TopicSummary | null>(null);
  const [openTopics, setOpenTopics] = useState<TopicSummary[]>([]);
  const openFloors = useRef(new Map<number, number>());
  const tabViews = useMemo(() => new Map<number, OpenTopicView>(), [
    preferences.keepOpenTopics, currentUser?.username, isAuthorized,
  ]);
  const [homeResumeTop, setHomeResumeTop] = useState<number>();
  const [messageResumeTop, setMessageResumeTop] = useState<number>();
  const homeFeedScrollTopRef = useRef<number>(0);
  const liveScrollTopByTopicRef = useRef(new Map<number, number>());
  const liveFloorByTopicRef = useRef(new Map<number, number>());
  const rememberTabScroll = useCallback((id: number, top: number) => {
    liveScrollTopByTopicRef.current.set(id, top);
    const view = tabViews.get(id);
    if (view) view.scrollTop = top;
  }, [tabViews]);
  const lastOpenTopic = useRef<TopicSummary | null>(null);
  const homeReaderClosed = useRef(false);
  const rememberOpenTopic = useCallback((topic: TopicSummary) => {
    setOpenTopics(previous => {
      const existing = previous.find(t => t.id === topic.id);
      if (!existing) return [...previous, topic];
      return existing.title === topic.title ? previous
        : previous.map(t => t.id === topic.id ? topic : t);
    });
  }, []);

  const [lastViewedFloorsByOwner, setLastViewedFloorsByOwner] = useState<Record<string, string>>({});
  const positionOwnerKey =
    preferences.rememberReadingFloor === false
      ? ""
      : isAuthorized && currentUser?.username
        ? currentUser.username.trim().toLowerCase()
        : "guest";
  const initialRustFloorsEncoded = positionOwnerKey
    ? (lastViewedFloorsByOwner[positionOwnerKey] ?? "")
    : undefined;
  const positions = useMemo(
    () =>
      createTopicPositions(
        positionOwnerKey,
        initialRustFloorsEncoded,
        isAuthorized ? currentUser?.userId : undefined
      ),
    [positionOwnerKey, initialRustFloorsEncoded, isAuthorized, currentUser?.userId]
  );
  useEffect(() => {
    window.addEventListener("pagehide", positions.flush);
    return () => {
      window.removeEventListener("pagehide", positions.flush);
      positions.flush();
    };
  }, [positions]);
  const rememberOpenFloor = useCallback((id: number, floor: number, regular: boolean, explicit = false) => {
    liveFloorByTopicRef.current.set(id, floor);
    if (preferences.keepOpenTopics) openFloors.current.set(id, floor);
    if (regular) positions.record(id, floor, explicit);
  }, [positions, preferences.keepOpenTopics]);
  const [activeDetail, setActiveDetail] = useState<TopicDetailModel | null>(null);
  const activeDetailRef = useRef<TopicDetailModel | null>(null);
  activeDetailRef.current = activeDetail;
  const [readerLoading, setReaderLoading] = useState(false);
  const [readerFilterLoading, setReaderFilterLoading] = useState(false);
  const [readerError, setReaderError] = useState<string | null>(null);
  const [readerErrorIsChallenge429, setReaderErrorIsChallenge429] = useState(false);
  const [readerRetryAt, setReaderRetryAt] = useState(0);
  const [targetFloor, setTargetFloor] = useState<number | null>(null);
  const [targetFloorHighlight, setTargetFloorHighlight] = useState(false);
  const [targetFloorFocusFooter, setTargetFloorFocusFooter] = useState(false);
  const [targetInlineReply, setTargetInlineReply] = useState<InlineReplyJumpTarget | null>(null);
  const inlineReplyJumpSeqRef = useRef(0);
  const [onlyOpFilter, setOnlyOpFilter] = useState(false);
  const [summaryFilter, setSummaryFilter] = useState(false);
  const [homeReaderHistory, setHomeReaderHistory] = useState<
    Array<{ summary: TopicSummary; floor: number; scrollTop?: number }>
  >([]);

  // Messages split-pane reader state (independent from Home reader!)
  const [msgSummary, setMsgSummary] = useState<TopicSummary | null>(null);
  const [msgDetail, setMsgDetail] = useState<TopicDetailModel | null>(null);
  const msgDetailRef = useRef<TopicDetailModel | null>(null);
  msgDetailRef.current = msgDetail;
  const [msgReaderLoading, setMsgReaderLoading] = useState(false);
  const [msgFilterLoading, setMsgFilterLoading] = useState(false);
  const [msgReaderError, setMsgReaderError] = useState<string | null>(null);
  const [msgReaderErrorIsChallenge429, setMsgReaderErrorIsChallenge429] = useState(false);
  const [msgReaderRetryAt, setMsgReaderRetryAt] = useState(0);
  const [msgTargetFloor, setMsgTargetFloor] = useState<number | null>(null);
  const [msgTargetFloorHighlight, setMsgTargetFloorHighlight] = useState(false);
  const [msgTargetFloorFocusFooter, setMsgTargetFloorFocusFooter] = useState(false);
  const [msgTargetInlineReply, setMsgTargetInlineReply] = useState<InlineReplyJumpTarget | null>(null);
  const [msgOnlyOp, setMsgOnlyOp] = useState(false);
  const [msgSummaryFilter, setMsgSummaryFilter] = useState(false);
  const [msgReaderHistory, setMsgReaderHistory] = useState<
    Array<{ summary: TopicSummary; floor: number; scrollTop?: number }>
  >([]);
  const [pendingPmRecipient, setPendingPmRecipient] = useState<string | null>(null);

  // Overlays & modals
  const [qrLoginInitialMode, setQrLoginInitialMode] = useState<"generate" | "redeem" | undefined>(
    undefined
  );
  const [qrDeepLinkPrefill, setQrDeepLinkPrefill] = useState<{ uri: string; username: string } | null>(null);
  const [authStatusHint, setAuthStatusHint] = useState<string | null>(null);
  const authPending = useRef(false);
  const deferredGuest = useRef(false);
  const browserAuthWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [guestPrompt, setGuestPrompt] = useState<{ title: string; subtitle: string } | null>(null);
  const [showGlobalSearch, setShowGlobalSearch] = useState<boolean | null>(null);
  const [composerReq, setComposerReq] = useState<ComposerLaunchRequest | null>(null);
  const [composerAppendQuote, setComposerAppendQuote] = useState<{
    text: string;
    nonce: number;
  } | null>(null);
  const composerReqRef = useRef<ComposerLaunchRequest | null>(null);
  composerReqRef.current = composerReq;
  const composerExitGuardRef = useRef<((proceed: () => void) => void) | null>(null);
  const topicReqSeqRef = useRef(0);
  const msgReqSeqRef = useRef(0);
  const lastTopicClickMsRef = useRef(0);
  const activeSummaryRef = useRef<TopicSummary | null>(null);
  activeSummaryRef.current = activeSummary;
  const targetFloorRef = useRef<number | null>(null);
  targetFloorRef.current = targetFloor;
  const msgSummaryRef = useRef<TopicSummary | null>(null);
  msgSummaryRef.current = msgSummary;
  const msgTargetFloorRef = useRef<number | null>(null);
  msgTargetFloorRef.current = msgTargetFloor;
  const [inspectedUserState, setInspectedUserState] = useState<{
    username: string;
    hideChatAction: boolean;
  } | null>(null);
  const inspectedUsername = inspectedUserState?.username ?? null;
  const inspectedUserHideChat = inspectedUserState?.hideChatAction ?? false;
  const setInspectedUsername = useCallback((uname: string | null) => {
    setInspectedUserState(uname ? { username: uname, hideChatAction: false } : null);
  }, []);
  const inspectUserFromChat = useCallback(
    (uname: string, opts?: { hideChatAction?: boolean }) => {
      setInspectedUserState(
        uname ? { username: uname, hideChatAction: Boolean(opts?.hideChatAction) } : null
      );
    },
    []
  );
  const [messagesActiveSubTab, setMessagesActiveSubTab] = useState<"NOTIFICATIONS" | "PM" | "CHAT">("NOTIFICATIONS");
  const [requestedMessagesSubTab, setRequestedMessagesSubTab] = useState<
    "NOTIFICATIONS" | "PM" | "CHAT" | null
  >(null);
  const [inspectedBadge, setInspectedBadge] = useState<GrantedBadge | null>(null);
  const [lastVerifiedAtMs, setLastVerifiedAtMs] = useState<number | null>(null);
  const [profileBadges, setProfileBadges] = useState<GrantedBadge[]>([]);
  const [profileBadgesLoading, setProfileBadgesLoading] = useState(false);
  const [profileBadgesAttemptedOwner, setProfileBadgesAttemptedOwner] = useState("");
  const [badgeNetRetrySeq, setBadgeNetRetrySeq] = useState(0);
  const profileBadgesHydratedOwnerRef = useRef<string>("");
  const profileBadgesOwnerRef = useRef<string>("");
  const profileBadgesInFlightOwnerRef = useRef<string>("");
  useEffect(() => {
    const bumpOnNetworkRestore = () => {
      const owner = isAuthorized ? (currentUser?.username?.trim() || "") : "";
      if (owner && currentTab === "PROFILE" && profileBadgesOwnerRef.current !== owner) {
        setBadgeNetRetrySeq((seq) => seq + 1);
      }
    };
    window.addEventListener("online", bumpOnNetworkRestore);
    let unlistenEch: (() => void) | null = null;
    let alive = true;
    void listen("lindo://ech-updated", bumpOnNetworkRestore)
      .then((fn) => {
        if (alive) unlistenEch = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      window.removeEventListener("online", bumpOnNetworkRestore);
      unlistenEch?.();
    };
  }, [currentTab, isAuthorized, currentUser?.username]);
  useEffect(() => {
    const owner = isAuthorized ? (currentUser?.username?.trim() || "") : "";
    if (!owner) {
      profileBadgesHydratedOwnerRef.current = "";
      profileBadgesOwnerRef.current = "";
      profileBadgesInFlightOwnerRef.current = "";
      setProfileBadges([]);
      setProfileBadgesAttemptedOwner("");
      setProfileBadgesLoading(false);
      return;
    }
    const cached = readCachedUserBadges(owner);
    if (profileBadgesHydratedOwnerRef.current !== owner) {
      profileBadgesHydratedOwnerRef.current = owner;
      profileBadgesOwnerRef.current = "";
      profileBadgesInFlightOwnerRef.current = "";
      setProfileBadges(cached);
      setProfileBadgesAttemptedOwner(cached.length > 0 ? owner : "");
      setProfileBadgesLoading(false);
    } else if (cached.length > 0 && profileBadgesOwnerRef.current !== owner) {
      setProfileBadges((prev) => (prev.length > 0 ? prev : cached));
    }
    if (
      currentTab !== "PROFILE" ||
      profileBadgesOwnerRef.current === owner ||
      profileBadgesInFlightOwnerRef.current === owner
    ) {
      return;
    }
    let cancelled = false;
    profileBadgesInFlightOwnerRef.current = owner;
    if (cached.length === 0) {
      setProfileBadgesLoading(true);
    }
    // Visible PROFILE tab without cached badges MUST run as foreground (`background = false`)
    // so it preempts background ReadingSync `/challenge` locks instead of starving for 22s.
    fetchUserBadges(owner, cached.length > 0, true)
      .then((list) => {
        if (!cancelled && profileBadgesInFlightOwnerRef.current === owner) {
          profileBadgesOwnerRef.current = owner;
          setProfileBadges(list);
          setProfileBadgesAttemptedOwner(owner);
        }
      })
      .catch(() => {
        if (!cancelled && profileBadgesInFlightOwnerRef.current === owner) {
          // Exit loading skeleton to `[徽章 >]` fallback on cold failure while keeping
          // `profileBadgesOwnerRef.current !== owner` eligible for post-verify / network-restore retry.
          setProfileBadgesAttemptedOwner(owner);
        }
      })
      .finally(() => {
        if (profileBadgesInFlightOwnerRef.current === owner) {
          profileBadgesInFlightOwnerRef.current = "";
          if (!cancelled) {
            setProfileBadgesLoading(false);
          }
        }
      });
    return () => {
      cancelled = true;
      if (profileBadgesInFlightOwnerRef.current === owner) {
        profileBadgesInFlightOwnerRef.current = "";
      }
    };
  }, [currentTab, isAuthorized, currentUser?.username, lastVerifiedAtMs, badgeNetRetrySeq]);
  const [lightboxState, setLightboxState] = useState<{
    src: string;
    images?: string[];
    index?: number;
  } | null>(null);
  // 当前增强阅读弹窗要展示的话题；nonce 用于强制重建弹窗（同一话题再次点击时也能重新加载）。
  // 该状态同时作为阻塞浮层标记，暂停底层快捷键、背景动画、阅读计时等。
  const enhancedReaderRef = useRef<EnhancedReadingHandle>(null);
  const [enhancedTopic, setEnhancedTopic] = useState<{
    topicId: number;
    targetPostNumber?: number | null;
    title?: string;
    nonce: number;
    history: EnhancedReadingSnapshot[];
    restore?: EnhancedReadingSnapshot;
  } | null>(null);
  const [globalNotice, setGlobalNoticeState] = useState<string | null>(null);
  const [globalNoticeNonce, setGlobalNoticeNonce] = useState(0);
  const setGlobalNotice = useCallback((next: React.SetStateAction<string | null>) => {
    setGlobalNoticeState(next);
    setGlobalNoticeNonce((n) => n + 1);
  }, []);
  const [pendingReviewNotice, setPendingReviewNotice] = useState<{
    action: "NEW_TOPIC" | "REPLY";
  } | null>(null);
  const [profileOpenRequest, setProfileOpenRequest] = useState<{
    sheet: "activity";
    activityFilter: "pending";
    nonce: number;
  } | null>(null);
  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((v) => !v);
  }, []);
  const toggleHomeTopHeader = useCallback(() => {
    setHomeTopHeaderCollapsed((v) => !v);
  }, []);
  const [profileWorkbench, setProfileWorkbench] = useState<ProfileWorkbenchSection | null>(null);
  const [profileWorkbenchActivityFilter, setProfileWorkbenchActivityFilter] =
    useState<ActivitySubFilter | undefined>(undefined);
  const [profilePreviewDraft, setProfilePreviewDraft] = useState<ProfileDraftPreviewItem | null>(null);
  const profileWorkbenchActive = currentTab === "PROFILE" && profileWorkbench !== null;
  const profileWorkbenchActiveRef = useRef(profileWorkbenchActive);
  profileWorkbenchActiveRef.current = profileWorkbenchActive;
  const isWideLayout = windowWidth >= 860;
  const discoverReading = currentTab === "DISCOVER" && narrowShowingReader && (isWideLayout || !!activeSummary);
  const communityOwner = isAuthorized ? currentUser?.username ?? "" : "";
  const [chatChannel, setChatChannel] = useState<number>();
  const chatRefreshRef = useRef<HTMLButtonElement>(null);
  const viewingChat = chatOpen && currentTab === "MESSAGES" && !!communityOwner && !switchingBusy && !pendingPmRecipient;
  const narrowChat = viewingChat && !isWideLayout;
  useEffect(() => {
    setChatOpen(false);
    setChatChannel(undefined);
  }, [communityOwner, switchingBusy]);
  useEffect(() => {
    if (currentTab !== "MESSAGES" || pendingPmRecipient || narrowShowingReader) setChatOpen(false);
  }, [currentTab, pendingPmRecipient, narrowShowingReader]);
  const openChat = useCallback((channel?: number) => {
    setPendingPmRecipient(null);
    setCurrentTab("MESSAGES");
    setNarrowShowingReader(false);
    setFeedCollapsed(false);
    setChatCollapsed(false);
    if (channel != null) setChatChannel(channel);
    else requestMessagesTabTap();
    setChatOpen(true);
  }, [requestMessagesTabTap]);
  const feedCollapsed = narrowChat ? !!chatChannel : feedCollapsedState && (currentTab !== "DISCOVER" || (isWideLayout && discoverReading));
  const feedCollapsedRef = useRef(feedCollapsed);
  feedCollapsedRef.current = feedCollapsed;
  // Right reader pane is collapsed by default (no topic open) and tracked PER split tab so a topic
  // opened on HOME never leaves an empty expanded placeholder on MESSAGES (and vice versa).
  const homeReaderCollapsedRef = useRef(homeReaderCollapsed);
  homeReaderCollapsedRef.current = homeReaderCollapsed;
  const msgReaderCollapsedRef = useRef(msgReaderCollapsed);
  msgReaderCollapsedRef.current = msgReaderCollapsed;
  const profileReaderCollapsedRef = useRef(profileReaderCollapsed);
  profileReaderCollapsedRef.current = profileReaderCollapsed;
  // True only when the user explicitly collapsed HOME's right pane (so `autoOpenFirstTopic` stays quiet).
  const homeReaderManuallyCollapsedRef = useRef(false);
  const msgReaderManuallyCollapsedRef = useRef(false);
  // The reader is shared with Home, but entering Discover starts with its full list.
  const readerCollapsed = viewingChat ? (narrowChat ? !chatChannel : chatCollapsed)
    : currentTab === "DISCOVER" ? !discoverReading || !isWideLayout
    : profileWorkbenchActive ? profileReaderCollapsed
    : currentTab === "MESSAGES" ? msgReaderCollapsed : homeReaderCollapsed;
  const readerCollapsedRef = useRef(readerCollapsed);
  readerCollapsedRef.current = readerCollapsed;
  const setReaderCollapsed = useCallback(
    (next: boolean) => {
      if (viewingChat) {
        setChatCollapsed(next);
      } else if (currentTab === "DISCOVER") {
        setNarrowShowingReader(!next);
      } else if (profileWorkbenchActive) {
        setProfileReaderCollapsed(next);
      } else if (currentTab === "MESSAGES") {
        msgReaderManuallyCollapsedRef.current = next;
        setMsgReaderCollapsed(next);
      } else {
        homeReaderManuallyCollapsedRef.current = next;
        setHomeReaderCollapsed(next);
      }
    },
    [currentTab, viewingChat, profileWorkbenchActive]
  );
  const lastHomeTabClickAtRef = useRef(0);
  const lastHomeDoubleRefreshAtRef = useRef(0);
  const [paneAnimKind, setPaneAnimKind] = useState<"feed" | "reader" | null>(null);
  const paneAnimTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enableAnimationsRef = useRef(preferences.enableAnimations);
  enableAnimationsRef.current = preferences.enableAnimations;
  const lightweightRef = useRef(normalizeThemeStyle(preferences.themeStyle) === "lightweight");
  lightweightRef.current = normalizeThemeStyle(preferences.themeStyle) === "lightweight";
  const feedLoadedOnceRef = useRef(false);

  useEffect(() => {
    return () => {
      if (paneAnimTimerRef.current) clearTimeout(paneAnimTimerRef.current);
      document.documentElement.classList.remove("lindo-pane-animating");
    };
  }, []);

  const triggerPaneAnim = useCallback((kind: "feed" | "reader") => {
    if (paneAnimTimerRef.current) {
      clearTimeout(paneAnimTimerRef.current);
      paneAnimTimerRef.current = null;
    }
    if (lightweightRef.current) {
      setPaneAnimKind(null);
      document.documentElement.classList.remove("lindo-pane-animating");
      return;
    }
    setPaneAnimKind(kind);
    document.documentElement.classList.add("lindo-pane-animating");
    paneAnimTimerRef.current = setTimeout(() => {
      paneAnimTimerRef.current = null;
      setPaneAnimKind(null);
      document.documentElement.classList.remove("lindo-pane-animating");
    }, 275);
  }, []);
  const [verification, dispatchVerification] = useReducer(verificationStatus, initialVerificationStatus);
  const cfAttentionNeeded = verification.attentionNeeded && !suggestedLoginUser;
  const connectionRecovering = verification.stage === "recovering";
  const connectionPending = verification.stage === "unavailable";
  const verifyActive = verification.pillVisible || verification.manualBusy;
  const pauseTimings = verification.attentionNeeded || verification.pillVisible || verification.stage === "panel" || connectionRecovering || connectionPending;
  const deferTimingsResume = useRef(false);
  const wasPausedForTimings = useRef(false);
  useEffect(() => {
    if (pauseTimings) {
      deferTimingsResume.current = false;
      wasPausedForTimings.current = true;
      pauseAndDropPendingTimings();
    } else if (wasPausedForTimings.current) {
      wasPausedForTimings.current = false;
      if (!deferTimingsResume.current) {
        resumeTimingsAfterVerify();
      }
    }
  }, [pauseTimings]);
  const homeReady = homeReadyAccount === (currentUser?.username ?? "");
  const discoverSession = useMemo(createDiscoverSession, [communityOwner, isAuthorized]);
  const [panel, setPanel] = useState<{ owner: string; route: CommunityRoute } | null>(null);
  const community = !switchingBusy && panel?.owner === communityOwner ? panel.route : null;
  const setCommunity = useCallback((route: CommunityRoute | null) => {
    setPanel(route ? { owner: communityOwner, route } : null);
  }, [communityOwner]);
  useEffect(() => { setPanel(null); }, [communityOwner, switchingBusy]);
  const pauseMessageSync = pauseTimings || switchingBusy || authCompleting || showAuthModal || showQrLoginModal;
  const { unread: chatUnread, unreadCount: chatUnreadCount, channels, updates: chatUpdates, chatList, upsertChannel } = useDirectChatUnread(
    isAuthorized && homeReady ? currentUser?.userId : undefined,
    currentUser?.username,
    pauseMessageSync,
    uiSignals.notifRefreshSeq,
    viewingChat,
    currentTab === "MESSAGES"
  );
  const messageBadgeCount = isAuthorized ? unreadCount + chatUnreadCount : 0;
  useEffect(() => {
    if (isAuthorized) recordBreadcrumb("Unread", `rail=${messageBadgeCount} notifications=${notifications} pm=${privateMessages} chat=${chatUnreadCount}`);
  }, [isAuthorized, messageBadgeCount, notifications, privateMessages, chatUnreadCount]);
  useEffect(() => {
    if (!communityOwner || switchingBusy) return;
    void setChatBadgeInRust(communityOwner, chatUnreadCount).catch(() => {});
  }, [communityOwner, chatUnreadCount, switchingBusy]);

  // Authoritative Dock/App-icon forum badge reconciliation: never let a stale startup
  // persisted count or invalidated cache leave the macOS/Windows badge stuck non-zero after reading.
  useEffect(() => {
    if (!isAuthorized || !currentUser?.username || !homeReady || switchingBusy) return;
    const ownerLower = currentUser.username.trim().toLowerCase();
    const forumBadgeTotal = Math.max(0, notifications + privateMessages);
    const prev = lastSyncedForumBadgeRef.current;
    if (prev && prev.owner === ownerLower && prev.count === forumBadgeTotal) return;
    lastSyncedForumBadgeRef.current = { owner: ownerLower, count: forumBadgeTotal };
    void setUnreadBadgeInRust(forumBadgeTotal).catch(() => {});
  }, [isAuthorized, currentUser?.username, homeReady, switchingBusy, notifications, privateMessages]);

  const localNotifyContextRef = useRef({
    currentTab,
    viewingChat,
    messagesActiveSubTab,
  });
  localNotifyContextRef.current = { currentTab, viewingChat, messagesActiveSubTab };
  const localNotifyOwnerRef = useRef<string>("");
  useEffect(() => {
    if (!isAuthorized || !currentUser?.username) {
      setRequestedMessagesSubTab(null);
      latestPushNotifRef.current = null;
      lastEvaluatedPushSeqRef.current = 0;
      lastSyncedForumBadgeRef.current = null;
      lastMessageBusUserIdRef.current = null;
      if (localNotifyOwnerRef.current) {
        localNotifyOwnerRef.current = "";
        void resetLocalNotificationState();
      }
      return;
    }
    if (!homeReady || switchingBusy) return;
    const owner = currentUser.username;
    const ownerLower = owner.trim().toLowerCase();
    if (
      latestPushNotifRef.current &&
      (latestPushNotifRef.current.owner !== ownerLower || notifications <= 0)
    ) {
      latestPushNotifRef.current = null;
    }
    localNotifyOwnerRef.current = owner;
    const ctx = localNotifyContextRef.current;
    const activeSurface: "messages_notifications" | "messages_pm" | "messages_chat" | "other" =
      ctx.currentTab !== "MESSAGES"
        ? "other"
        : ctx.viewingChat || ctx.messagesActiveSubTab === "CHAT"
          ? "messages_chat"
          : ctx.messagesActiveSubTab === "PM"
            ? "messages_pm"
            : "messages_notifications";
    const cachedNotif = notifications > 0 ? getLatestCachedUnreadNotification() : null;
    const pushNotif =
      notifications > 0 && latestPushNotifRef.current?.owner === ownerLower
        ? latestPushNotifRef.current
        : null;
    const latestNotif =
      cachedNotif && pushNotif
        ? pushNotif.id > cachedNotif.id
          ? pushNotif
          : cachedNotif
        : cachedNotif ?? pushNotif;
    const fromLivePush = Boolean(
      pushNotif && pushNotif.seq > lastEvaluatedPushSeqRef.current && latestNotif === pushNotif
    );
    if (pushNotif && pushNotif.seq > lastEvaluatedPushSeqRef.current) {
      lastEvaluatedPushSeqRef.current = pushNotif.seq;
    }
    void evaluateAndNotifyMessages({
      owner,
      notifications,
      privateMessages,
      chatUnread: chatUnreadCount,
      appInForeground: isWindowActive(),
      activeSurface,
      enabled: true,
      forumReady: homeReady,
      chatReady: chatList.ready,
      latestNotificationId: latestNotif?.id ?? 0,
      latestActor: latestNotif?.actor ?? "",
      latestTitle: latestNotif?.title ?? "",
      fromLivePush,
    });
  }, [
    isAuthorized,
    currentUser?.username,
    homeReady,
    switchingBusy,
    notifications,
    privateMessages,
    chatUnreadCount,
    chatList.ready,
    uiSignals.notifRefreshSeq,
    pushNotifSeq,
    currentTab,
    viewingChat,
    messagesActiveSubTab,
  ]);
  const [siteWindowRescue, setSiteWindowRescue] = useState<SiteWindowRescueEvent | null>(null);
  const [rescueSwitching, setRescueSwitching] = useState(false);
  const lastFeedSyncedAtRef = useRef<number>(Date.now());
  const backgroundPollInFlightRef = useRef(false);
  const feedPollSchedule = useRef({ resumeAt: 0, retryAt: 0, failures: 0 });

  const [checkingBetaUpdate, setCheckingBetaUpdate] = useState(false);
  const [betaModalInfo, setBetaModalInfo] = useState<DesktopUpdateInfo | null>(null);
  const [installingBetaUpdate, setInstallingBetaUpdate] = useState(false);
  const [betaUpdateError, setBetaUpdateError] = useState<string | null>(null);

  // 增强阅读弹窗等阻塞浮层打开期间不弹出更新提示，避免多层弹窗叠加。
  const update = useUpdatePrompt(
    bootstrapped,
    (isAuthorized || isGuestMode) && !composerReq && !showAuthModal && !showQrLoginModal &&
      !guestPrompt && !authCompleting && !switchingBusy && !showLogoutConfirm &&
      !verifyActive && verification.stage !== "panel" && !globalNotice && !pendingReviewNotice && !showGlobalSearch &&
      !lightboxState && !enhancedTopic && !inspectedBadge && !inspectedUsername && !showSiteBadgesModal &&
      !betaModalInfo && !checkingBetaUpdate && !installingBetaUpdate,
    setGlobalNotice
  );
  const updateInfo = update.info;
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressPayload | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const closeUpdate = useCallback(() => {
    if (installingUpdate) return;
    setUpdateError(null);
    update.close();
  }, [installingUpdate, update.close]);
  const closeBetaUpdate = useCallback(() => {
    if (installingBetaUpdate) return;
    setBetaUpdateError(null);
    setBetaModalInfo(null);
  }, [installingBetaUpdate]);

  const isDark = useMemo(() => {
    if (preferences.appearance === "light") return false;
    if (preferences.appearance === "dark") return true;
    return systemPrefersDark;
  }, [preferences.appearance, systemPrefersDark]);
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;

  useEffect(() => {
    setUiSettingsCollector(() => {
      const p = preferencesRef.current;
      const split = Number.isFinite(p.splitFraction) ? p.splitFraction.toFixed(2) : "0.39";
      return [
        `themeStyle=${p.themeStyle || "standard"}`,
        `colorScheme=${normalizeColorSchemePreset(p.colorSchemePreset)}`,
        `darkMode=${isDarkRef.current}`,
        `hideMascot=${Boolean(p.hideMascot)}`,
        `enableAnimations=${p.enableAnimations !== false}`,
        `compactFeed=${Boolean(p.compactFeed)}`,
        `splitFraction=${split}`,
        `readerCollapsed=${readerCollapsedRef.current}`,
        `floatingRefreshButton=${Boolean(p.floatingRefreshButton)}`,
        `enhanceReading=${Boolean(p.enhanceReading)}`,
        `appIcon=${normalizeDesktopAppIcon(p.appIcon)}`,
        `pinnedCount=${pinnedTopicsRef.current.length}`,
      ].join(" · ");
    });
    return () => setUiSettingsCollector(null);
  }, []);

  const prevTabForBreadcrumbRef = useRef<MainTab>(currentTab);
  useEffect(() => {
    if (prevTabForBreadcrumbRef.current !== currentTab) {
      prevTabForBreadcrumbRef.current = currentTab;
      recordBreadcrumb("UI", `tab=${currentTab}`);
    }
  }, [currentTab]);

  const prevSearchOpenRef = useRef<boolean>(false);
  useEffect(() => {
    const isOpen = showGlobalSearch === true;
    if (isOpen && !prevSearchOpenRef.current) {
      recordBreadcrumb("UI", "openSearch");
    }
    prevSearchOpenRef.current = isOpen;
  }, [showGlobalSearch]);

  const prevSelectedTagRef = useRef<string | null>(selectedTag);
  useEffect(() => {
    if (prevSelectedTagRef.current !== selectedTag) {
      prevSelectedTagRef.current = selectedTag;
      recordBreadcrumb("UI", selectedTag ? "filterTag(active)" : "filterTag(clear)");
    }
  }, [selectedTag]);

  const readingForum = currentTab === "HOME" || discoverReading || profileWorkbenchActive;
  const splitWorkspace = isWideLayout && (readingForum || currentTab === "MESSAGES");
  const visibleTopic = viewingChat ? null : isWideLayout
    ? (profileWorkbenchActive && profilePreviewDraft
        ? null
        : readingForum
          ? activeSummary
          : currentTab === "MESSAGES"
            ? msgSummary
            : null)
    : (narrowShowingReader && !(profileWorkbenchActive && profilePreviewDraft) ? activeSummary : null);
  const viewingMessage = isWideLayout && currentTab === "MESSAGES" && !viewingChat;
  const visibleDetail = viewingMessage ? msgDetail : activeDetail;
  const visibleOnlyOp = viewingMessage ? msgOnlyOp : onlyOpFilter;
  const visibleFilteredSummary = viewingMessage ? msgSummaryFilter : summaryFilter;
  const visibleBusy = viewingMessage ? msgFilterLoading : readerFilterLoading;
  const visibleError = viewingMessage ? msgReaderError : readerError;
  useLayoutEffect(() => {
    if (!preferences.keepOpenTopics || !visibleTopic) return;
    if (visibleError) {
      tabViews.delete(visibleTopic.id);
    } else if (visibleDetail?.id === visibleTopic.id && !visibleBusy && visibleDetail.posts.length) {
      const scrollTop = tabViews.get(visibleDetail.id)?.scrollTop;
      tabViews.delete(visibleDetail.id);
      tabViews.set(visibleDetail.id, { detail: visibleDetail, onlyOp: visibleOnlyOp, summaryFilter: visibleFilteredSummary, scrollTop });
      // Bound retained full TopicDetailModel snapshots in open-tab cache to cap heap growth.
      while (tabViews.size > 12) {
        const oldestTabId = tabViews.keys().next().value;
        if (oldestTabId === undefined || oldestTabId === visibleDetail.id) break;
        tabViews.delete(oldestTabId);
      }
    }
  }, [preferences.keepOpenTopics, tabViews, visibleTopic?.id, visibleDetail, visibleError, visibleBusy, visibleOnlyOp, visibleFilteredSummary]);
  useEffect(() => {
    if (visibleTopic) {
      lastOpenTopic.current = visibleTopic;
      if (preferences.keepOpenTopics) rememberOpenTopic(visibleTopic);
    }
  }, [visibleTopic, preferences.keepOpenTopics, rememberOpenTopic]);

  useEffect(() => {
    if (!preferences.keepOpenTopics) {
      openFloors.current.clear();
      setOpenTopics(previous => previous.length ? [] : previous);
    } else if (lastOpenTopic.current) {
      rememberOpenTopic(lastOpenTopic.current);
    }
  }, [preferences.keepOpenTopics, rememberOpenTopic]);

  const inMainApp = isAuthorized || isGuestMode;
  const visibleReader = useRef(false);
  visibleReader.current = readingForum && (isWideLayout || narrowShowingReader);
  useEffect(() => {
    if (isAuthorized) return;
    const target = guestTarget.current;
    if (target && "topic" in target && (!visibleReader.current || activeSummary?.id !== target.topic)) {
      guestTarget.current = undefined;
    }
  }, [isAuthorized, currentTab, activeSummary?.id, isWideLayout, narrowShowingReader]);

  // Resizing from narrow overlay reader into wide split-pane keeps the open topic visible in the right pane.
  const prevWideLayoutRef = useRef(isWideLayout);
  useEffect(() => {
    const wasNarrow = !prevWideLayoutRef.current;
    prevWideLayoutRef.current = isWideLayout;
    if (wasNarrow && isWideLayout && narrowShowingReader && activeSummary && !readingForum) {
      setCurrentTab("HOME");
    }
    // The reader panes default to collapsed; keep an already-open topic visible after widening the window.
    if (wasNarrow && isWideLayout) {
      if (activeSummary && !homeReaderManuallyCollapsedRef.current) setHomeReaderCollapsed(false);
      if (msgSummary && !msgReaderManuallyCollapsedRef.current) setMsgReaderCollapsed(false);
      if (profileWorkbenchActive && (activeSummary || profilePreviewDraft)) {
        setProfileReaderCollapsed(false);
      }
    }
  }, [isWideLayout, narrowShowingReader, activeSummary, msgSummary, readingForum, profileWorkbenchActive, profilePreviewDraft]);

  const uiVisualMode = useMemo(
    () =>
      resolveUiVisualMode(
        preferences.themeStyle,
        false,
        preferences.enableAnimations,
        isDark
      ),
    [preferences.themeStyle, preferences.enableAnimations, isDark]
  );
  const effectiveAnimations = uiVisualMode.enableAnimations;
  enableAnimationsRef.current = effectiveAnimations;
  lightweightRef.current = uiVisualMode.lightweight;

  useLayoutEffect(() => {
    setApiDarkTheme(isDark);
    applyPaletteToDocument(
      isDark,
      preferences.themeOption,
      preferences.fontScale,
      uiVisualMode.themeStyle,
      preferences.colorSchemePreset
    );
    document.documentElement.classList.toggle("lindo-hide-mascot", uiVisualMode.hideMascot);
    document.documentElement.dataset.appIcon = normalizeDesktopAppIcon(preferences.appIcon);
  }, [
    isDark,
    preferences.themeOption,
    preferences.fontScale,
    preferences.colorSchemePreset,
    preferences.appIcon,
    uiVisualMode.themeStyle,
    uiVisualMode.hideMascot,
  ]);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle("lindo-reduce-motion", !effectiveAnimations);
  }, [effectiveAnimations]);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const [hasBootstrapped, setHasBootstrapped] = useState(false);
  const [appIconStatus, setAppIconStatus] = useState<{
    error?: string | null;
    appliedKey?: string | null;
  }>({});
  const lastSyncedNativeIconRef = useRef<string>("");

  const applyDesktopIconAsset = useCallback(
    async (
      iconKey: string,
      systemDarkNow: boolean,
      targetPlatform: "macos" | "windows" | "linux"
    ) => {
      const normalized = normalizeDesktopAppIcon(iconKey);
      const isBundledNative =
        normalized === "emblem_amber" || (normalized === "emblem_auto" && systemDarkNow);
      if (isBundledNative) {
        return setDesktopAppIcon(normalized, "");
      }
      const probeCanvas =
        typeof document !== "undefined" ? document.createElement("canvas") : null;
      const has2d = Boolean(probeCanvas?.getContext?.("2d"));
      const pngBase64 = has2d
        ? await renderDesktopAppIconPngBase64(normalized, {
            systemDark: systemDarkNow,
            platform: targetPlatform,
          })
        : "";
      return setDesktopAppIcon(normalized, pngBase64);
    },
    []
  );

  useEffect(() => {
    if (!hasBootstrapped) return;
    const activeIcon = normalizeDesktopAppIcon(preferences.appIcon);
    const isBundledNative =
      activeIcon === "emblem_amber" || (activeIcon === "emblem_auto" && systemPrefersDark);
    const stamp = `${activeIcon}|${systemPrefersDark}|${platform}`;
    if (lastSyncedNativeIconRef.current === stamp) return;
    if (isBundledNative) {
      const hadPriorNativeSync = lastSyncedNativeIconRef.current.length > 0;
      lastSyncedNativeIconRef.current = stamp;
      if (hadPriorNativeSync) {
        void applyDesktopIconAsset(activeIcon, systemPrefersDark, platform).catch(
          () => {}
        );
      }
      return;
    }
    const probeCanvas =
      typeof document !== "undefined" ? document.createElement("canvas") : null;
    if (!probeCanvas?.getContext?.("2d")) return;
    lastSyncedNativeIconRef.current = stamp;
    void applyDesktopIconAsset(activeIcon, systemPrefersDark, platform).catch(
      () => {}
    );
  }, [hasBootstrapped, preferences.appIcon, systemPrefersDark, platform, applyDesktopIconAsset]);

  useEffect(() => {
    let lastCommittedWidth = window.innerWidth;
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const commitWidth = (next: number) => {
      if (next === lastCommittedWidth) return;
      lastCommittedWidth = next;
      setWindowWidth(next);
    };
    const onResize = () => {
      const next = window.innerWidth;
      // Flush wide/narrow breakpoint transitions immediately; throttle continuous edge dragging
      // so root App + Feed + Reader don't re-render on every single pixel.
      if ((next >= 860) !== (lastCommittedWidth >= 860)) {
        if (resizeTimer) {
          clearTimeout(resizeTimer);
          resizeTimer = null;
        }
        commitWidth(next);
        return;
      }
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        commitWidth(window.innerWidth);
      }, 100);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (resizeTimer) clearTimeout(resizeTimer);
    };
  }, []);

  useEffect(() => {
    if (!globalNotice) return;
    const durationMs =
      globalNotice.startsWith("已复制") || globalNotice.startsWith("已保存") ? 2200 : 3200;
    const t = setTimeout(() => setGlobalNoticeState(null), durationMs);
    return () => clearTimeout(t);
  }, [globalNotice, globalNoticeNonce]);

  const browserLoginUntil = useRef(0);
  const initialSessionSyncedAccountRef = useRef<string | null>(null);
  const accountOwner = useRef<string | null | undefined>(undefined);
  const syncFromRustState = useCallback(async () => {
    const started = performance.now();
    const serial = ++bootSerial.current;
    const boot = await bootstrapApp();
    // Consume destructive `Option::take()` QR deep-link payload BEFORE stale-serial early return
    // so overlapping cold-start `syncFromRustState()` calls never silently drop the deep-link.
    if (boot.pendingQrDeeplink?.uri) {
      const uri = String(boot.pendingQrDeeplink.uri).trim();
      if (uri) {
        setQrDeepLinkPrefill({
          uri,
          username: String(boot.pendingQrDeeplink.username || "").trim(),
        });
        setQrLoginInitialMode("redeem");
        setShowQrLoginModal(true);
      }
    } else if (boot.pendingQrDeeplinkError) {
      setGlobalNotice(String(boot.pendingQrDeeplinkError));
    }
    if (serial !== bootSerial.current) return boot;
    const initial = previousAuth.current === undefined;
    const entered = previousAuth.current === false && boot.isAuthorized;
    previousAuth.current = boot.isAuthorized;
    if (entered) {
      const pending = guestTarget.current;
      guestTarget.current = undefined;
      const topic = visibleReader.current ? activeSummaryRef.current : null;
      const reading = topic && activeDetailRef.current?.archetype !== "private_message"
        ? {kind:"reader" as const, topic:topic.id, floor:openFloors.current.get(topic.id) ?? targetFloorRef.current ?? undefined}
        : undefined;
      const wanted = pending && (!("topic" in pending) || pending.topic === reading?.topic) ? pending : reading;
      if (wanted?.kind === "category") {
        setCurrentTab("HOME");
        setSelectedCategoryId(wanted.id);
        setSelectedTag(null);
      } else setResumeAfterLogin(wanted);
    } else if (!initial && !boot.isAuthorized && boot.state.expiredUsername != null) {
      clearTopicDetailCache();
      guestTarget.current = undefined;
      setResumeAfterLogin(undefined);
      setSelectedCategoryId(null);setSelectedTag(null);setCurrentSort("latest");setLatestSubFilter("activity");
      setCurrentTab("HOME");setNarrowShowingReader(false);
    }
    browserLoginUntil.current = started + (boot.recentBrowserLoginMs ?? 0);
    const username = boot.state.currentUser?.username ?? null;
    if (accountOwner.current !== undefined && accountOwner.current !== username) {
      setEnhancedTopic(null);
      clearTopicDetailCache();
      resetNotificationReadState();
      setLoginHint("none");
      verificationBlocked.current = { feed: "idle", more: "idle", reader: false, message: false };
      ++feedGenerationRef.current;
      feedPollSchedule.current = { resumeAt: 0, retryAt: 0, failures: 0 };
      ++topicReqSeqRef.current;
      ++msgReqSeqRef.current;
      setHomeReadyAccount(undefined);
      initialSessionSyncedAccountRef.current = null;
      attemptedPinOpHealIdsRef.current.clear();
      setTopics([]);
      baselineMaxTopicIdRef.current = 0;
      setBaselineMaxTopicId(0);
      setCustomTopUiOpen(false);
      setCustomTopAppliedRange(null);
      setLatestSubFilter("activity");
      setProfileWorkbench(null);
      setProfileWorkbenchActivityFilter(undefined);
      setProfilePreviewDraft(null);
      setProfileReaderCollapsed(true);
      setFeedError(null);
      setFeedErrorIsChallenge429(false);
      setLoadMoreError(null);
      setLoadMoreErrorIsChallenge429(false);
      setLoadMoreRetryAt(0);
      lastOpenTopic.current = null;
      homeReaderClosed.current = false;
      setOpenTopics([]);
      openFloors.current.clear();
      setActiveSummary(null);
      setActiveDetail(null);
      setTargetInlineReply(null);
      setReaderError(null);
      setReaderErrorIsChallenge429(false);
      setMsgSummary(null);
      setMsgDetail(null);
      setHomeReaderHistory([]);
      setMsgReaderHistory([]);
      setPendingPmRecipient(null);
      setComposerAppendQuote(null);
      setInspectedUsername(null);
      setInspectedBadge(null);
      setMsgTargetInlineReply(null);
      setMsgReaderError(null);
      setMsgReaderErrorIsChallenge429(false);
      setPendingFeed(createEmptyPendingFeedSnapshot());
      feedLoadedOnceRef.current = false;
      setFeedCollapsed(false);
      setHomeReaderCollapsed(true);
      setMsgReaderCollapsed(true);
      homeReaderManuallyCollapsedRef.current = false;
      msgReaderManuallyCollapsedRef.current = false;
      setComposerReq(null);
      dispatchVerification({ type: "verified" });
      setLastVerifiedAtMs(null);
      setCfAttentionDismissed(false);
      setReadingSyncVerifyNeeded(false);
      setReadingSyncDismissed(false);
    }
    accountOwner.current = username;
    setPlatform(boot.platform);
    document.documentElement.dataset.platform = boot.platform;
    setIsAuthorized(boot.isAuthorized);
    setCurrentUser(boot.state.currentUser ?? null);
    setExpiredUsername(boot.state.expiredUsername ?? null);
    if (boot.state.expiredUsername != null && !boot.isAuthorized) {
      if (!boot.state.expiredUsername) setExpiredUsername("");
      writeGuestChoice("expired");
      setIsGuestMode(true);
    } else if (initial && !boot.isAuthorized) {
      const choice = readGuestChoice();
      if (choice === "expired") setExpiredUsername("");
      deferredGuest.current = authPending.current && choice !== "welcome";
      setIsGuestMode(guestBoot(choice, false, authPending.current));
    }
    if (boot.isAuthorized) {
      deferredGuest.current = false;
      if (readGuestChoice() !== "welcome") writeGuestChoice("welcome");
      setIsGuestMode(false);
      setAuthStatusHint(null);
    }
    setSavedAccounts(boot.state.savedAccounts ?? []);
    const normalizedPrefs = normalizeUserPreferences(boot.state.preferences);
    setPreferences(normalizedPrefs);
    if (initial) {
      setCurrentSort(
        resolveInitialFeedSort(
          normalizedPrefs.defaultFeedSort,
          Boolean(boot.isAuthorized && boot.state.currentUser)
        )
      );
    }
    setHasBootstrapped(true);
    setReadFloors(boot.state.readFloors ?? {});
    setLastViewedFloorsByOwner(boot.state.lastViewedFloorsByOwner ?? {});
    setDrafts(boot.state.drafts ?? {});
    const normalizedPins = normalizePinnedTopicList(boot.state.pinnedTopics ?? []);
    pinnedTopicsRef.current = normalizedPins;
    setPinnedTopics(normalizedPins);
    const unverifiedPinIds = normalizedPins
      .filter((item) => !item.opVerified && !attemptedPinOpHealIdsRef.current.has(item.topicId))
      .map((item) => item.topicId);
    if (unverifiedPinIds.length > 0) {
      for (const tid of unverifiedPinIds) {
        attemptedPinOpHealIdsRef.current.add(tid);
      }
      void Promise.all(unverifiedPinIds.map((tid) => fetchPinnedTopicOpMetadata(tid))).then(
        (resolvedList) => {
          if (serial !== bootSerial.current) return;
          const byId = new Map<number, NonNullable<(typeof resolvedList)[number]>>();
          for (const meta of resolvedList) {
            if (meta?.opUsername) byId.set(meta.topicId, meta);
          }
          if (byId.size === 0 || pinnedTopicsRef.current.length === 0) return;
          let changed = false;
          const healed = pinnedTopicsRef.current.map((item) => {
            const meta = byId.get(item.topicId);
            if (!meta) return item;
            const nextTitle = item.title && !item.title.startsWith("话题 #") ? item.title : meta.title || item.title;
            const nextCat = item.categoryName || meta.categoryName || "";
            const nextColor = item.categoryColorHex || meta.categoryColorHex || "";
            const nextTags = item.tags && item.tags.length > 0 ? item.tags : meta.tags;
            const nextAuthor = meta.opUsername;
            const nextAvatar = meta.opAvatarTemplate || (
              item.authorUsername && item.authorUsername.toLowerCase() === nextAuthor.toLowerCase()
                ? item.authorAvatarTemplate || ""
                : ""
            );
            const nextOpVerified = Boolean(nextAuthor && nextAvatar);
            if (
              nextTitle === item.title &&
              nextCat === (item.categoryName || "") &&
              nextColor === (item.categoryColorHex || "") &&
              nextAuthor === (item.authorUsername || "") &&
              nextAvatar === (item.authorAvatarTemplate || "") &&
              nextOpVerified === Boolean(item.opVerified)
            ) {
              return item;
            }
            changed = true;
            return {
              ...item,
              title: nextTitle,
              ...(nextCat ? { categoryName: nextCat } : {}),
              ...(nextColor ? { categoryColorHex: nextColor } : {}),
              ...(nextTags && nextTags.length > 0 ? { tags: nextTags } : {}),
              authorUsername: nextAuthor,
              ...(nextAvatar ? { authorAvatarTemplate: nextAvatar } : { authorAvatarTemplate: undefined }),
              ...(nextOpVerified ? { opVerified: true } : {}),
            };
          });
          if (changed) {
            const normalizedHealed = normalizePinnedTopicList(healed);
            pinnedTopicsRef.current = normalizedHealed;
            setPinnedTopics(normalizedHealed);
            savePinnedTopicsInRust(normalizedHealed).catch(() => {});
          }
        }
      );
    }
    seedForumBadges(username, boot.state.unreadNotifications ?? 0);
    setBootstrapped(true);
    return boot;
  }, []);

  const loadFeed = useCallback(
    async (opts?: {
      sort?: FeedSort;
      period?: TopPeriod;
      categoryId?: number | null;
      tag?: string | null;
      silent?: boolean;
      reason?: "verification" | "manual" | "auto_recover";
      bypassShortCache?: boolean;
    }) => {
      const reqGen = ++feedGenerationRef.current;
      verificationBlocked.current.feed = "idle";
      verificationBlocked.current.more = "idle";
      setLoadingMoreTopics(false);
      const sort = opts?.sort ?? currentSort;
      const period = opts?.period ?? topPeriod;
      const catId = opts?.categoryId !== undefined ? opts.categoryId : selectedCategoryId;
      const tg = opts?.tag !== undefined ? opts.tag : selectedTag;
      const activeCustomRange = sort === "top" ? customTopAppliedRange : null;

      if (activeCustomRange && !isAuthorizedRef.current) {
        setCustomTopUiOpen(false);
        setCustomTopAppliedRange(null);
        setFeedLoading(false);
        setGuestPrompt({
          title: "登录后按自定义日期排行",
          subtitle: "自定义时间段热门排行依赖站内高级检索，登录 LINUX DO 账号后即可使用",
        });
        return;
      }

      if (!opts?.silent) {
        feedLoadedOnceRef.current = false;
        setFeedLoading(true);
      }
      setFeedError(null);
      setFeedErrorIsChallenge429(false);
      setFeedRetryAt(0);
      setLoadMoreError(null);
      setLoadMoreErrorIsChallenge429(false);
      setLoadMoreRetryAt(0);
      setPendingFeed(createEmptyPendingFeedSnapshot());

      const started = performance.now();
      const trace = `request=${reqGen} sort=${sort} source=${opts?.reason ?? "view"}`;
      if (opts?.reason) recordBreadcrumb("Feed", `refreshStart(${opts.reason}, sort=${sort})`);
      try {
        const matchedCatSlug =
          catId != null
            ? categoriesRef.current.find((c) => c.id === catId)?.slug ?? null
            : null;
        const res = activeCustomRange
          ? await fetchCustomRangeTopTopics({
              after: activeCustomRange.after,
              before: activeCustomRange.before,
              order: activeCustomRange.order,
              categoryId: catId,
              categorySlug: matchedCatSlug,
              tag: tg,
              page: 1,
              bypassShortCache: Boolean(opts?.bypassShortCache),
            })
          : await fetchTopicFeed({
              sort,
              page: 0,
              categoryId: catId,
              tag: tg,
              topPeriod: period,
              order: sort === "latest" ? latestFeedOrder : undefined,
              username: currentUser?.username,
              bypassShortCache: opts?.bypassShortCache ?? (sort === "new" || sort === "unread"),
            });
        if (reqGen !== feedGenerationRef.current) return;
        if (opts?.reason) {
          recordBreadcrumb(
            "Feed",
            `refreshOk(${opts.reason}, topics=${res.topics.length}, ${Math.round(performance.now() - started)}ms)`
          );
        }
        feedLoadedOnceRef.current = true;
        setHomeReadyAccount(currentUser?.username ?? "");
        const nextBaselineMax = computeMaxTopicId(res.topics);
        baselineMaxTopicIdRef.current = nextBaselineMax;
        setBaselineMaxTopicId(nextBaselineMax);
        setTopics(res.topics);
        setFeedPage(0);
        setHasMoreTopics(res.hasMore);
        lastFeedSyncedAtRef.current = Date.now();
        feedPollSchedule.current.failures = 0;
        feedPollSchedule.current.retryAt = 0;
      } catch (err: any) {
        if (reqGen !== feedGenerationRef.current) return;
        const waitingForVerification = err instanceof SiteError && err.retryReadAfterVerification;
        verificationBlocked.current.feed = waitingForVerification ? "blocked" : "idle";
        if (opts?.reason || waitingForVerification) {
          diagLog("WARN", "NETWORK", "HomeFeed", "话题列表加载未完成",
            `${trace} status=${err instanceof SiteError ? err.status : "unknown"} waitingForVerification=${waitingForVerification}`);
        }
        setFeedRetryAt(serverRetryDeadline(err));
        setFeedErrorIsChallenge429(err instanceof SiteError && err.isChallenge429);
        setFeedError(err?.message || "加载动态失败，请重试");
      } finally {
        if (reqGen === feedGenerationRef.current) {
          setFeedLoading(false);
        }
      }
    },
    [currentSort, latestFeedOrder, topPeriod, customTopAppliedRange, selectedCategoryId, selectedTag, currentUser?.username]
  );

  const launchOrAppendComposer = useCallback((req: ComposerLaunchRequest) => {
    const text = req.replyQuote || req.initialRaw;
    const insertion = text ? { text, nonce: Date.now() + Math.random() } : null;
    let enriched = req;
    if ((req.action === "REPLY" || req.action === "EDIT") && req.topicId) {
      const matchDetail =
        activeDetailRef.current?.id === req.topicId
          ? activeDetailRef.current
          : msgDetailRef.current?.id === req.topicId
            ? msgDetailRef.current
            : null;
      const matchSummary =
        activeSummaryRef.current?.id === req.topicId
          ? activeSummaryRef.current
          : msgSummaryRef.current?.id === req.topicId
            ? msgSummaryRef.current
            : null;
      const floor = req.replyToPostNumber ?? req.postNumber ?? 1;
      const target = matchDetail?.posts.find((post) => post.postNumber === floor);
      const poster = floor === 1 ? matchSummary?.originalPoster : undefined;
      const fallbackUsername = target?.username ?? poster?.username;
      const fallbackDisplayName = target?.displayName ?? poster?.name;
      const fallbackAvatar = target?.avatarTemplate ?? poster?.avatarTemplate;
      const fallbackAnim = target?.animatedAvatar ?? poster?.animatedAvatar;
      enriched = {
        ...req,
        topicTitle:
          req.topicTitle || matchDetail?.title || matchSummary?.title || req.initialTitle,
        replyToThumbnail: req.replyToThumbnail || (req.action === "REPLY" && req.replyToPostNumber && target && !req.replyQuote
          ? extractPostReplyPreview(target.id, target.cookedHtml).firstImageUrl ?? undefined : undefined),
        replyToUsername: req.replyToUsername || fallbackUsername || undefined,
        replyToDisplayName: req.replyToDisplayName || fallbackDisplayName || undefined,
        replyToAvatarTemplate: req.replyToAvatarTemplate || fallbackAvatar || undefined,
        replyToAnimatedAvatar:
          req.replyToAnimatedAvatar !== undefined ? req.replyToAnimatedAvatar : fallbackAnim,
      };
    }
    const prev = composerReqRef.current;
    if (
      prev &&
      prev.action === "REPLY" &&
      enriched.action === "REPLY" &&
      prev.topicId &&
      prev.topicId === enriched.topicId &&
      (!req.draftKeyOverride || req.draftKeyOverride === prev.draftKeyOverride)
    ) {
      if (insertion) setComposerAppendQuote(insertion);
      setComposerReq({
        ...prev,
        topicTitle: enriched.topicTitle ?? prev.topicTitle,
        replyToPostNumber: enriched.replyToPostNumber,
        replyToUsername: enriched.replyToUsername,
        replyToDisplayName: enriched.replyToDisplayName,
        replyToAvatarTemplate: enriched.replyToAvatarTemplate,
        replyToAnimatedAvatar: enriched.replyToAnimatedAvatar,
        replyToSnippet: enriched.replyToSnippet,
        replyToThumbnail: enriched.replyToThumbnail,
      });
      return;
    }
    const open = () => {
      if (enriched.action === "REPLY" && !enriched.draftKeyOverride) {
        enriched = { ...enriched, draftKeyOverride: localReplySlot(enriched, drafts) };
      }
      setComposerAppendQuote(req.replyQuote ? insertion : null);
      recordBreadcrumb("UI", `openComposer(action=${enriched.action})`);
      setComposerReq(enriched);
    };
    if (prev && composerExitGuardRef.current) composerExitGuardRef.current(open);
    else open();
  }, [drafts]);

  const handleFloorSeen = useCallback((tid: number, floor: number) => {
    recordConfirmedTopicFloorForNotifications(tid, floor);
    setReadFloors((prev) => {
      const old = prev[String(tid)] ?? 0;
      if (floor <= old) return prev;
      recordReadFloorInRust(tid, floor).catch(() => {});
      return { ...prev, [String(tid)]: floor };
    });
  }, []);

  const openTopic = useCallback(
    async (
      topic: TopicSummary,
      opts?: {
        floor?: number | null;
        highlightFloor?: boolean;
        onlyOp?: boolean;
        summary?: boolean;
        forceRefresh?: boolean;
        inPlace?: boolean;
        filterSwitch?: boolean;
        trackVisit?: boolean;
        bypassGuard?: boolean;
        resumeTab?: boolean;
        focusFooter?: boolean;
        scrollTop?: number;
        newTab?: boolean;
        fromTabBar?: boolean;
        preserveActiveTab?: boolean;
        replaceTabId?: number | null;
      }
    ): Promise<{ addedReplies?: number; error?: string } | void> => {
      if (!opts?.inPlace) {
        homeReaderManuallyCollapsedRef.current = false;
        if (homeReaderCollapsedRef.current) {
          if (isWideLayout && readingForum) triggerPaneAnim("reader");
          setHomeReaderCollapsed(false);
        }
        if (profileWorkbenchActiveRef.current) {
          setProfilePreviewDraft(null);
          if (profileReaderCollapsedRef.current) {
            if (isWideLayout) triggerPaneAnim("reader");
            setProfileReaderCollapsed(false);
          }
        }
      }
      if (
        !opts?.forceRefresh &&
        !opts?.inPlace &&
        !opts?.filterSwitch &&
        opts?.floor == null &&
        opts?.onlyOp == null &&
        opts?.summary == null &&
        isWideLayout &&
        readingForum &&
        !(profileWorkbenchActiveRef.current && profilePreviewDraft !== null) &&
        activeSummary?.id === topic.id &&
        activeDetail?.id === topic.id &&
        !readerError
      ) {
        return;
      }
      const prevActiveId =
        opts?.replaceTabId !== undefined ? opts.replaceTabId : activeSummaryRef.current?.id ?? null;
      const curComposer = composerReqRef.current;
      const openComposerHasUnsentDraft = (() => {
        if (opts?.preserveActiveTab) return true;
        if (
          !curComposer ||
          curComposer.action === "NEW_TOPIC" ||
          !curComposer.topicId ||
          prevActiveId == null ||
          curComposer.topicId !== prevActiveId
        ) {
          return false;
        }
        if (curComposer.initialRaw?.trim() || curComposer.replyQuote?.trim()) return true;
        if (
          Object.values(draftsRef.current).some(
            (d) => d.topicId === prevActiveId && Boolean(d.raw?.trim() || d.title?.trim())
          )
        ) {
          return true;
        }
        if (typeof document !== "undefined") {
          const liveTextarea = document.querySelector<HTMLTextAreaElement>(
            'textarea[aria-autocomplete="list"]'
          );
          if (liveTextarea && liveTextarea.value.trim().length > 0) {
            return true;
          }
        }
        return false;
      })();
      if (
        !opts?.bypassGuard &&
        curComposer &&
        curComposer.action !== "NEW_TOPIC" &&
        curComposer.topicId &&
        curComposer.topicId !== topic.id &&
        composerExitGuardRef.current
      ) {
        composerExitGuardRef.current(() => {
          void openTopic(topic, {
            ...opts,
            bypassGuard: true,
            preserveActiveTab: openComposerHasUnsentDraft,
            replaceTabId: prevActiveId,
          });
        });
        return;
      }
      setComposerReq((prev) =>
        prev && prev.action !== "NEW_TOPIC" && prev.topicId && prev.topicId !== topic.id
          ? null
          : prev
      );
      if (!opts?.inPlace && !opts?.forceRefresh) {
        recordBreadcrumb("UI", `openTopic(id=${topic.id})`);
      }
      homeReaderClosed.current = false;
      verificationBlocked.current.reader = false;
      const seq = ++topicReqSeqRef.current;
      const savedView = opts?.resumeTab && opts.floor == null && !opts.focusFooter ? tabViews.get(topic.id) : undefined;
      const nextOnlyOp = savedView?.onlyOp ?? opts?.onlyOp ?? false;
      const nextSummary = savedView?.summaryFilter ?? (!nextOnlyOp && Boolean(opts?.summary));
      const remembered = positions.get(topic.id);
      const serverLastRead = Math.max(topic.lastReadPostNumber ?? 0, readFloors[String(topic.id)] ?? 0);
      const desiredFloor = chooseResumeFloor(
        { ...opts, rememberReadingFloor: preferences.rememberReadingFloor !== false },
        preferences.keepOpenTopics ? openFloors.current.get(topic.id) : undefined,
        remembered,
        serverLastRead > 1 ? serverLastRead : null,
        topic.highestPostNumber
      );
      const curDetail = activeDetailRef.current;
      const isInPlace = Boolean(
        opts?.inPlace &&
        curDetail &&
        curDetail.id === topic.id &&
        curDetail.posts.length > 0
      );
      const isFilterSwitch = Boolean(
        opts?.filterSwitch &&
        !isInPlace &&
        curDetail &&
        curDetail.id === topic.id &&
        curDetail.posts.length > 0
      );
      const prevOnlyOp = onlyOpFilter;
      const prevSummary = summaryFilter;
      const prevPostsCount = curDetail?.postsCount ?? topic.postsCount ?? 0;
      const shouldTrack = isAuthorized && !isInPlace && !isFilterSwitch && opts?.trackVisit !== false;
      const canHitCache =
        (!opts?.forceRefresh || isFilterSwitch) &&
        !isInPlace &&
        !nextOnlyOp &&
        !nextSummary;
      const cached = canHitCache ? getCachedTopicDetail(topic.id) : null;
      const instantCached = !desiredFloor || desiredFloor <= 1 ||
        (opts?.resumeTab && opts.floor == null && cached?.posts.some(p => p.postNumber === desiredFloor))
        ? cached : null;

      if (isFilterSwitch) {
        setTargetInlineReply(null);
        setOnlyOpFilter(nextOnlyOp);
        setSummaryFilter(nextSummary);
        setReaderError(null);
        setReaderErrorIsChallenge429(false);
        if (instantCached) {
          setReaderFilterLoading(false);
          setActiveDetail((prev) => applyTopicFilterResult(prev, instantCached));
          requestFilterSettled();
          return;
        }
        setReaderFilterLoading(true);
      } else if (!isInPlace) {
        if (
          preferences.keepOpenTopics &&
          preferences.multiTabBrowserClickMode &&
          !opts?.newTab &&
          !opts?.fromTabBar
        ) {
          setOpenTopics((previous) => {
            const alreadyIdx = previous.findIndex((t) => t.id === topic.id);
            if (alreadyIdx >= 0) {
              return previous[alreadyIdx].title === topic.title
                ? previous
                : previous.map((t) => (t.id === topic.id ? topic : t));
            }
            if (
              !openComposerHasUnsentDraft &&
              prevActiveId != null &&
              prevActiveId !== topic.id &&
              previous.some((t) => t.id === prevActiveId)
            ) {
              openFloors.current.delete(prevActiveId);
              tabViews.delete(prevActiveId);
              liveScrollTopByTopicRef.current.delete(prevActiveId);
              return previous.map((t) => (t.id === prevActiveId ? topic : t));
            }
            return [...previous, topic];
          });
        }
        setHomeResumeTop(opts?.scrollTop ?? savedView?.scrollTop);
        setTargetInlineReply(null);
        setActiveSummary(topic);
        setOnlyOpFilter(nextOnlyOp);
        setSummaryFilter(nextSummary);
        setTargetFloor(desiredFloor);
        setTargetFloorHighlight(
          Boolean(opts?.highlightFloor && desiredFloor && (desiredFloor > 1 || opts?.focusFooter))
        );
        setTargetFloorFocusFooter(Boolean(opts?.focusFooter));
        setNarrowShowingReader(true);
        setReaderError(null);
        setReaderErrorIsChallenge429(false);
        setReaderRetryAt(0);
        setReaderFilterLoading(false);
        if (shouldTrack) {
          recordLocalTopicVisit({
            topicId: topic.id,
            title: topic.title,
            categoryId: topic.categoryId,
            categoryName: topic.categoryName,
            categoryColorHex: topic.categoryColorHex,
            authorUsername: topic.originalPoster.username,
            authorName: topic.originalPoster.name,
            authorAvatar: topic.originalPoster.avatarTemplate,
            replyCount: topic.replyCount,
            views: topic.views,
          });
        }
      }

      if (savedView) {
        setReaderLoading(false);
        setActiveDetail(savedView.detail);
        requestTargetJump();
        return;
      }

      if (!isFilterSwitch && instantCached) {
        if (isAuthorized && instantCached.posts.length > 0) {
          const singleFloorAllRead =
            instantCached.posts.length === 1 &&
            (topic.unreadPosts || 0) === 0 &&
            instantCached.posts[0].isRead;
          const initFloor = singleFloorAllRead
            ? Math.max(
                instantCached.lastReadPostNumber ?? 0,
                instantCached.highestPostNumber ?? 0,
                topic.highestPostNumber ?? 0,
                1
              )
            : Math.max(instantCached.lastReadPostNumber ?? 0, 1);
          handleFloorSeen(instantCached.id, initFloor);
        }
        setReaderLoading(false);
        setActiveDetail(instantCached);
        requestTargetJump();
        return;
      }

      if (!isInPlace && !isFilterSwitch && (opts?.forceRefresh || activeDetail?.id !== topic.id)) {
        setActiveDetail(null);
      }
      if (!isFilterSwitch) {
        setReaderLoading(true);
      }

      const nowClickMs = Date.now();
      const prevClickMs = lastTopicClickMsRef.current;
      lastTopicClickMsRef.current = nowClickMs;

      try {
        if (!opts?.forceRefresh && !isInPlace && !isFilterSwitch && prevClickMs > 0 && nowClickMs - prevClickMs < 750) {
          // Rapid topic skimming protection: wait 165ms; if user clicked another topic, abort BEFORE firing any network call!
          await new Promise((r) => setTimeout(r, 165));
          if (seq !== topicReqSeqRef.current) return;
        }
        const fetchTargetFloor = isFilterSwitch
          ? null
          : isInPlace
            ? desiredFloor && desiredFloor > 12 && !nextOnlyOp && !nextSummary
              ? desiredFloor
              : null
            : desiredFloor;
        const effectiveOpUsername =
          curDetail?.id === topic.id && curDetail.opUsername
            ? curDetail.opUsername
            : topic.originalPoster.username;
        const detail = await fetchTopicDetail(topic.id, {
          targetPostNumber: fetchTargetFloor,
          onlyOpUsername: nextOnlyOp ? effectiveOpUsername : null,
          filterSummary: nextSummary,
          trackVisit: shouldTrack,
          forceRefresh: opts?.forceRefresh || isInPlace || isFilterSwitch,
        });
        if (seq !== topicReqSeqRef.current) return;
        const opPost = detail.posts.find((p) => p.postNumber === 1) ?? detail.posts[0];
        if (shouldTrack) {
          recordLocalTopicVisit({
            topicId: detail.id,
            title: detail.title,
            categoryId: detail.categoryId,
            categoryName: detail.categoryName,
            categoryColorHex: detail.categoryColorHex,
            authorUsername: detail.opUsername || opPost?.username,
            authorName: opPost?.displayName,
            authorAvatar: opPost?.avatarTemplate,
            replyCount: Math.max(0, detail.postsCount - 1),
            views: detail.views,
          });
        }
        if (isFilterSwitch) {
          setReaderError(null);
          setReaderErrorIsChallenge429(false);
          setActiveDetail((prev) => applyTopicFilterResult(prev, detail));
          requestFilterSettled();
          return;
        }
        if (isInPlace) {
          setReaderError(null);
          setReaderErrorIsChallenge429(false);
          setActiveDetail((prev) => mergeTopicDetailInPlace(prev, detail, nextOnlyOp));
          setTopics((prev) =>
            prev.map((t) =>
              t.id === detail.id
                ? {
                    ...t,
                    postsCount: Math.max(t.postsCount, detail.postsCount),
                    highestPostNumber: Math.max(
                      t.highestPostNumber,
                      detail.highestPostNumber ?? 0,
                      detail.postsCount
                    ),
                    replyCount: Math.max(0, detail.postsCount - 1),
                    views: Math.max(t.views, detail.views),
                    likeCount: Math.max(t.likeCount, detail.likeCount),
                  }
                : t
            )
          );
          return { addedReplies: Math.max(0, detail.postsCount - prevPostsCount) };
        }
        if (isAuthorized && detail.posts.length > 0) {
          const singleFloorAllRead =
            detail.posts.length === 1 &&
            (topic.unreadPosts || 0) === 0 &&
            detail.posts[0].isRead;
          const initFloor = singleFloorAllRead
            ? Math.max(
                detail.lastReadPostNumber ?? 0,
                detail.highestPostNumber ?? 0,
                topic.highestPostNumber ?? 0,
                1
              )
            : Math.max(detail.lastReadPostNumber ?? 0, 1);
          handleFloorSeen(detail.id, initFloor);
        }
        setTopics((prev) =>
          prev.map((t) =>
            t.id === detail.id
              ? {
                  ...t,
                  unseen: isAuthorized ? false : t.unseen,
                  postsCount: Math.max(t.postsCount, detail.postsCount),
                  highestPostNumber: Math.max(
                    t.highestPostNumber,
                    detail.highestPostNumber ?? 0,
                    detail.postsCount
                  ),
                }
              : t
          )
        );
        setActiveDetail(detail);
        requestTargetJump();
      } catch (err: any) {
        if (seq !== topicReqSeqRef.current) return;
        const msg = err?.message || (isInPlace || isFilterSwitch ? "切换筛选失败，请稍后重试" : "帖子加载失败，请重试");
        if (isFilterSwitch) {
          setOnlyOpFilter(prevOnlyOp);
          setSummaryFilter(prevSummary);
          setGlobalNotice(msg);
          return { error: msg };
        }
        if (isInPlace) {
          return { error: msg };
        }
        verificationBlocked.current.reader = err instanceof SiteError && err.retryReadAfterVerification;
        setReaderRetryAt(serverRetryDeadline(err));
        setReaderErrorIsChallenge429(err instanceof SiteError && err.isChallenge429);
        setReaderError(msg);
      } finally {
        if (seq === topicReqSeqRef.current) {
          setReaderLoading(false);
          setReaderFilterLoading(false);
        }
      }
    },
    [
      preferences.keepOpenTopics,
      preferences.multiTabBrowserClickMode,
      tabViews,
      positions,
      activeDetail?.id,
      activeSummary?.id,
      profilePreviewDraft,
      readingForum,
      currentTab,
      handleFloorSeen,
      isAuthorized,
      isWideLayout,
      readerError,
      onlyOpFilter,
      summaryFilter,
      triggerPaneAnim,
    ]
  );

  const openMessageTopic = useCallback(
    async (
      topic: TopicSummary,
      opts?: {
        floor?: number | null;
        highlightFloor?: boolean;
        onlyOp?: boolean;
        summary?: boolean;
        forceRefresh?: boolean;
        inPlace?: boolean;
        filterSwitch?: boolean;
        bypassGuard?: boolean;
        resumeTab?: boolean;
        focusFooter?: boolean;
        scrollTop?: number;
      }
    ): Promise<{ addedReplies?: number; error?: string } | void> => {
      if (!opts?.inPlace) {
        setChatOpen(false);
        msgReaderManuallyCollapsedRef.current = false;
        if (msgReaderCollapsedRef.current) {
          if (isWideLayout && currentTab === "MESSAGES") triggerPaneAnim("reader");
          setMsgReaderCollapsed(false);
        }
      }
      if (
        !opts?.forceRefresh &&
        !opts?.inPlace &&
        !opts?.filterSwitch &&
        opts?.floor == null &&
        opts?.onlyOp == null &&
        opts?.summary == null &&
        isWideLayout &&
        currentTab === "MESSAGES" &&
        msgSummary?.id === topic.id &&
        msgDetail?.id === topic.id &&
        !msgReaderError
      ) {
        return;
      }
      const curComposer = composerReqRef.current;
      if (
        !opts?.bypassGuard &&
        curComposer &&
        curComposer.action !== "NEW_TOPIC" &&
        curComposer.topicId &&
        curComposer.topicId !== topic.id &&
        composerExitGuardRef.current
      ) {
        composerExitGuardRef.current(() => {
          void openMessageTopic(topic, { ...opts, bypassGuard: true });
        });
        return;
      }
      setComposerReq((prev) =>
        prev && prev.action !== "NEW_TOPIC" && prev.topicId && prev.topicId !== topic.id
          ? null
          : prev
      );
      if (!opts?.inPlace && !opts?.forceRefresh) {
        recordBreadcrumb("UI", `openMessage(id=${topic.id})`);
      }
      verificationBlocked.current.message = false;
      const seq = ++msgReqSeqRef.current;
      const savedView = opts?.resumeTab && opts.floor == null && !opts.focusFooter ? tabViews.get(topic.id) : undefined;
      const nextOnlyOp = savedView?.onlyOp ?? opts?.onlyOp ?? false;
      const nextSummary = savedView?.summaryFilter ?? (!nextOnlyOp && Boolean(opts?.summary));
      const remembered = positions.get(topic.id);
      const serverLastRead = Math.max(topic.lastReadPostNumber ?? 0, readFloors[String(topic.id)] ?? 0);
      const desiredFloor = chooseResumeFloor(
        { ...opts, rememberReadingFloor: preferences.rememberReadingFloor !== false },
        preferences.keepOpenTopics ? openFloors.current.get(topic.id) : undefined,
        remembered,
        serverLastRead > 1 ? serverLastRead : null,
        topic.highestPostNumber
      );
      const curMsgDetail = msgDetailRef.current;
      const isInPlace = Boolean(
        opts?.inPlace &&
        curMsgDetail &&
        curMsgDetail.id === topic.id &&
        curMsgDetail.posts.length > 0
      );
      const isFilterSwitch = Boolean(
        opts?.filterSwitch &&
        !isInPlace &&
        curMsgDetail &&
        curMsgDetail.id === topic.id &&
        curMsgDetail.posts.length > 0
      );
      const prevMsgOnlyOp = msgOnlyOp;
      const prevMsgSummary = msgSummaryFilter;
      const prevPostsCount = curMsgDetail?.postsCount ?? topic.postsCount ?? 0;

      if (isFilterSwitch) {
        setMsgTargetInlineReply(null);
        setMsgOnlyOp(nextOnlyOp);
        setMsgSummaryFilter(nextSummary);
        setMsgReaderError(null);
        setMsgReaderErrorIsChallenge429(false);
        const instantCached =
          !nextOnlyOp && !nextSummary ? getCachedTopicDetail(topic.id) : null;
        if (instantCached) {
          setMsgFilterLoading(false);
          setMsgDetail((prev) => applyTopicFilterResult(prev, instantCached));
          requestMsgFilterSettled();
          return;
        }
        setMsgFilterLoading(true);
      } else if (!isInPlace) {
        setMessageResumeTop(opts?.scrollTop ?? savedView?.scrollTop);
        setMsgTargetInlineReply(null);
        setMsgSummary(topic);
        setMsgOnlyOp(nextOnlyOp);
        setMsgSummaryFilter(nextSummary);
        setMsgTargetFloor(desiredFloor);
        setMsgTargetFloorHighlight(
          Boolean(opts?.highlightFloor && desiredFloor && (desiredFloor > 1 || opts?.focusFooter))
        );
        setMsgTargetFloorFocusFooter(Boolean(opts?.focusFooter));
        setNarrowShowingReader(true);
        setMsgReaderError(null);
        setMsgReaderErrorIsChallenge429(false);
        setMsgReaderRetryAt(0);
        setMsgFilterLoading(false);
        recordLocalTopicVisit({
          topicId: topic.id,
          title: topic.title,
          categoryId: topic.categoryId,
          categoryName: topic.categoryName,
          categoryColorHex: topic.categoryColorHex,
          authorUsername: topic.originalPoster.username,
          authorName: topic.originalPoster.name,
          authorAvatar: topic.originalPoster.avatarTemplate,
          replyCount: topic.replyCount,
          views: topic.views,
        });
      }

      if (savedView) {
        setMsgReaderLoading(false);
        setMsgDetail(savedView.detail);
        requestMsgJump();
        return;
      }

      if (!isInPlace && !isFilterSwitch && (opts?.forceRefresh || msgDetail?.id !== topic.id)) {
        setMsgDetail(null);
      }
      if (!isFilterSwitch) {
        setMsgReaderLoading(true);
      }

      try {
        const fetchTargetFloor = isFilterSwitch
          ? null
          : isInPlace
            ? desiredFloor && desiredFloor > 12 && !nextOnlyOp && !nextSummary
              ? desiredFloor
              : null
            : desiredFloor;
        const effectiveOpUsername =
          curMsgDetail?.id === topic.id && curMsgDetail.opUsername
            ? curMsgDetail.opUsername
            : topic.originalPoster.username;
        const detail = await fetchTopicDetail(topic.id, {
          targetPostNumber: fetchTargetFloor,
          onlyOpUsername: nextOnlyOp ? effectiveOpUsername : null,
          filterSummary: nextSummary,
          trackVisit: !isInPlace && !isFilterSwitch,
          forceRefresh: opts?.forceRefresh || isInPlace || isFilterSwitch,
        });
        if (seq !== msgReqSeqRef.current) return;
        const opPost = detail.posts.find((p) => p.postNumber === 1) ?? detail.posts[0];
        if (!isInPlace && !isFilterSwitch) {
          recordLocalTopicVisit({
            topicId: detail.id,
            title: detail.title,
            categoryId: detail.categoryId,
            categoryName: detail.categoryName,
            categoryColorHex: detail.categoryColorHex,
            authorUsername: detail.opUsername || opPost?.username,
            authorName: opPost?.displayName,
            authorAvatar: opPost?.avatarTemplate,
            replyCount: Math.max(0, detail.postsCount - 1),
            views: detail.views,
          });
        }
        if (isFilterSwitch) {
          setMsgReaderError(null);
          setMsgReaderErrorIsChallenge429(false);
          setMsgDetail((prev) => applyTopicFilterResult(prev, detail));
          requestMsgFilterSettled();
          return;
        }
        if (isInPlace) {
          setMsgReaderError(null);
          setMsgReaderErrorIsChallenge429(false);
          setMsgDetail((prev) => mergeTopicDetailInPlace(prev, detail, nextOnlyOp));
          return { addedReplies: Math.max(0, detail.postsCount - prevPostsCount) };
        }
        setMsgDetail(detail);
        requestMsgJump();
      } catch (err: any) {
        if (seq !== msgReqSeqRef.current) return;
        const msg = err?.message || (isInPlace || isFilterSwitch ? "切换筛选失败，请稍后重试" : "消息内容加载失败，请重试");
        if (isFilterSwitch) {
          setMsgOnlyOp(prevMsgOnlyOp);
          setMsgSummaryFilter(prevMsgSummary);
          setGlobalNotice(msg);
          return { error: msg };
        }
        if (isInPlace) {
          return { error: msg };
        }
        verificationBlocked.current.message = err instanceof SiteError && err.retryReadAfterVerification;
        setMsgReaderRetryAt(serverRetryDeadline(err));
        setMsgReaderErrorIsChallenge429(err instanceof SiteError && err.isChallenge429);
        setMsgReaderError(msg);
      } finally {
        if (seq === msgReqSeqRef.current) {
          setMsgReaderLoading(false);
          setMsgFilterLoading(false);
        }
      }
    },
    [preferences.keepOpenTopics, tabViews, positions, msgDetail?.id, msgSummary?.id, currentTab, isWideLayout, msgReaderError, msgOnlyOp, msgSummaryFilter, triggerPaneAnim]
  );

  const makeSummaryById = useCallback(
    (topicId: number, fallbackTitle: string, postNumber?: number): TopicSummary => {
      const existing = topics.find((t) => t.id === topicId);
      if (existing) return existing;
      return {
        id: topicId,
        title: fallbackTitle,
        slug: "topic",
        postsCount: postNumber ?? 1,
        replyCount: 0,
        views: 0,
        likeCount: 0,
        highestPostNumber: postNumber ?? 1,
        unreadPosts: 0,
        unseen: false,
        pinned: false,
        closed: false,
        archived: false,
        bookmarked: false,
        tags: [],
        createdAt: "",
        lastPostedAt: "",
        originalPoster: {
          userId: 0,
          username: "linuxdo",
          avatarTemplate: "",
        },
      };
    },
    [topics]
  );

  const openTopicById = useCallback(
    (
      topicId: number,
      fallbackTitle: string,
      postNumber?: number,
      forceRefresh = false,
      focusFooter = false,
      openOpts?: { newTab?: boolean; stayInCurrentTab?: boolean }
    ) => {
      const effectiveFloor = postNumber && postNumber > 0 ? postNumber : focusFooter ? 1 : null;
      const summary = makeSummaryById(topicId, fallbackTitle, effectiveFloor ?? undefined);
      if (
        isWideLayout &&
        !discoverReading &&
        !profileWorkbenchActive &&
        !openOpts?.stayInCurrentTab
      ) {
        setCurrentTab("HOME");
      }
      if (profileWorkbenchActive) {
        setProfilePreviewDraft(null);
        setProfileReaderCollapsed(false);
      }
      void openTopic(summary, {
        floor: effectiveFloor,
        highlightFloor: Boolean(effectiveFloor && (effectiveFloor > 1 || focusFooter)),
        forceRefresh,
        focusFooter,
        resumeTab: effectiveFloor == null && !forceRefresh,
        newTab: openOpts?.newTab,
      });
    },
    [isWideLayout, discoverReading, profileWorkbenchActive, makeSummaryById, openTopic]
  );

  const openMessageTopicById = useCallback(
    (
      topicId: number,
      fallbackTitle: string,
      postNumber?: number,
      forceRefresh = false,
      focusFooter = false
    ) => {
      const effectiveFloor = postNumber && postNumber > 0 ? postNumber : focusFooter ? 1 : null;
      const summary = makeSummaryById(topicId, fallbackTitle, effectiveFloor ?? undefined);
      const shouldFlash = Boolean(effectiveFloor && (effectiveFloor > 1 || focusFooter));
      if (!isWideLayout) {
        openTopic(summary, {
          floor: effectiveFloor,
          highlightFloor: shouldFlash,
          forceRefresh,
          focusFooter,
          resumeTab: effectiveFloor == null && !forceRefresh,
        });
      } else {
        openMessageTopic(summary, {
          floor: effectiveFloor,
          highlightFloor: shouldFlash,
          forceRefresh,
          focusFooter,
          resumeTab: effectiveFloor == null && !forceRefresh,
        });
      }
    },
    [makeSummaryById, isWideLayout, openTopic, openMessageTopic]
  );

  const navigateTopicLinkInReader = useCallback(
    (tid: number, floor?: number, title?: string, fromFloor?: number) => {
      const label = title?.trim() || `话题 #${tid}`;
      if (isWideLayout && currentTab === "MESSAGES") {
        const cur = msgSummaryRef.current;
        if (cur && cur.id !== tid) {
          const curTitle = msgDetailRef.current?.title || cur.title;
          const savedScrollTop = liveScrollTopByTopicRef.current.get(cur.id);
          setMsgReaderHistory((prev) => [
            ...prev.filter((e) => e.summary.id !== cur.id).slice(-9),
            { summary: { ...cur, title: curTitle }, floor: fromFloor ?? msgTargetFloorRef.current ?? 1, scrollTop: savedScrollTop },
          ]);
        }
        openMessageTopicById(tid, label, floor, false);
      } else {
        const cur = activeSummaryRef.current;
        if (cur && cur.id !== tid) {
          const curTitle = activeDetailRef.current?.title || cur.title;
          const savedScrollTop = liveScrollTopByTopicRef.current.get(cur.id);
          setHomeReaderHistory((prev) => [
            ...prev.filter((e) => e.summary.id !== cur.id).slice(-9),
            { summary: { ...cur, title: curTitle }, floor: fromFloor ?? targetFloorRef.current ?? 1, scrollTop: savedScrollTop },
          ]);
        }
        openTopicById(tid, label, floor, false);
      }
    },
    [isWideLayout, currentTab, openMessageTopicById, openTopicById]
  );

  const goBackInReaderHistory = useCallback(() => {
    if (isWideLayout && currentTab === "MESSAGES") {
      setMsgReaderHistory((prev) => {
        if (prev.length === 0) return prev;
        const last = prev[prev.length - 1];
        void openMessageTopic(last.summary, {
          floor: last.scrollTop != null && last.floor <= 1 ? null : last.floor,
          scrollTop: last.scrollTop,
          resumeTab: true,
          highlightFloor: false,
        });
        return prev.slice(0, -1);
      });
    } else {
      setHomeReaderHistory((prev) => {
        if (prev.length === 0) return prev;
        const last = prev[prev.length - 1];
        void openTopic(last.summary, {
          floor: last.scrollTop != null && last.floor <= 1 ? null : last.floor,
          scrollTop: last.scrollTop,
          resumeTab: true,
          highlightFloor: false,
        });
        return prev.slice(0, -1);
      });
    }
  }, [isWideLayout, currentTab, openMessageTopic, openTopic]);

  const handleStartDirectChat = useCallback(
    async (recipientUsername: string): Promise<void> => {
      const clean = recipientUsername.trim().replace(/^[@＠]+/, "").trim();
      if (!clean) return;
      if (currentUser?.username && clean.toLowerCase() === currentUser.username.toLowerCase()) {
        setGlobalNotice("不能向自己发起一对一聊天");
        return;
      }
      const existing = channels.find(
        (c) => c.direct && c.peer && c.peer.toLowerCase() === clean.toLowerCase()
      );
      if (existing) {
        openChat(existing.id);
        return;
      }
      const { id, rawChannel } = await openOrCreateDirectMessageChannel(clean);
      upsertChannel(rawChannel);
      openChat(id);
    },
    [currentUser?.username, channels, openChat, upsertChannel]
  );

  const requestGuestLogin = useCallback(
    (
      title: string = DEFAULT_GUEST_LOGIN_PROMPT.title,
      subtitle: string = DEFAULT_GUEST_LOGIN_PROMPT.subtitle,
      target?: GuestTarget
    ) => {
      guestTarget.current = target;
      setShowAuthModal(false);
      setAuthModalStartAdding(false);
      setAuthStatusHint(null);
      setGuestPrompt({ title, subtitle });
    },
    []
  );

  const openAccountManagement = useCallback(() => {
    if (resolveAccountManagementTarget(isAuthorized, savedAccounts.length) === "guest_guide") {
      requestGuestLogin();
      return;
    }
    setGuestPrompt(null);
    setAuthStatusHint(null);
    setAuthModalStartAdding(false);
    setShowAuthModal(true);
  }, [isAuthorized, savedAccounts.length, requestGuestLogin]);

  const openQrLoginRedeem = useCallback(() => {
    setGuestPrompt(null);
    setShowAuthModal(false);
    setAuthModalStartAdding(false);
    setAuthStatusHint(null);
    setQrLoginInitialMode("redeem");
    setShowQrLoginModal(true);
  }, []);

  const handleSelectHomeCategory = useCallback(
    (catId: number | null) => {
      const decision = resolveRestrictedCategorySelection(catId, categories, isAuthorized);
      if (decision.blocked) {
        requestGuestLogin(decision.prompt.title, decision.prompt.subtitle, catId ? {kind:"category",id:catId} : undefined);
        return;
      }
      recordBreadcrumb("UI", `filterCategory(id=${decision.categoryId ?? "all"})`);
      setSelectedCategoryId(decision.categoryId);
    },
    [categories, isAuthorized, requestGuestLogin]
  );

  const handleSelectCategoryFromReader = useCallback(
    (categoryId?: number, slug?: string) => {
      let targetCat =
        categoryId != null ? categories.find((c) => c.id === categoryId) : undefined;
      if (!targetCat && slug) {
        const cleanSlug = slug.trim().toLowerCase();
        targetCat = categories.find(
          (c) => c.slug?.toLowerCase() === cleanSlug || c.name.toLowerCase() === cleanSlug
        );
      }
      const resolvedId = targetCat?.id ?? categoryId;
      if (!resolvedId) return;
      const decision = resolveRestrictedCategorySelection(resolvedId, categories, isAuthorized);
      if (decision.blocked) {
        requestGuestLogin(decision.prompt.title, decision.prompt.subtitle, resolvedId ? {kind:"category",id:resolvedId} : undefined);
        return;
      }
      recordBreadcrumb("UI", `filterCategory(id=${resolvedId})`);
      setSelectedCategoryId(resolvedId);
      setSelectedTag(null);
      setCurrentTab("HOME");
      setNarrowShowingReader(false);
      if (feedCollapsed) {
        triggerPaneAnim("feed");
        setFeedCollapsed(false);
      }
    },
    [categories, isAuthorized, feedCollapsed, requestGuestLogin, triggerPaneAnim]
  );

  const handleSelectTagFromReader = useCallback(
    (tag: string) => {
      const clean = tag.trim();
      if (!clean) return;
      setSelectedTag(clean);
      setCurrentTab("HOME");
      setNarrowShowingReader(false);
      if (feedCollapsed) {
        triggerPaneAnim("feed");
        setFeedCollapsed(false);
      }
    },
    [feedCollapsed, triggerPaneAnim]
  );

  const handleReactiveVerifyRef = useRef<() => void>(() => {});

  const openFeature = useCallback((target: Destination) => {
    if (authCompleting || switchingBusy || checkingBetaUpdate || installingBetaUpdate || betaModalInfo) return;
    if (target.id === "apps") setCommunity({page:"apps"});
    else setFeature(target);
  }, [authCompleting, switchingBusy, checkingBetaUpdate, installingBetaUpdate, betaModalInfo, setCommunity]);
  // React portals and rendered chat/post anchors all pass through the same allowlist.
  useEffect(() => {
    function follow(e: MouseEvent) {
      if (!(e.target instanceof Element) || e.target.closest('[contenteditable="true"]')) return;
      const href = e.target.closest("a[href]")?.getAttribute("href");
      const target = href && resolveFeature(href);
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.button === 0) openFeature(target);
    }
    document.addEventListener("click", follow, true);
    document.addEventListener("auxclick", follow, true);
    return () => {
      document.removeEventListener("click", follow, true);
      document.removeEventListener("auxclick", follow, true);
    };
  }, [openFeature]);
  const handleOpenInAppUrl = useCallback(
    (url: string, opts?: { compact?: boolean; appTitle?: string; forceInApp?: boolean }) => {
      const local = resolveFeature(url);
      if (local) { openFeature(local); return; }
      const trimmed = url.trim();
      const internalTopic = parseInternalTopicLink(trimmed);
      if (internalTopic) {
        navigateTopicLinkInReader(internalTopic.topicId, internalTopic.postNumber);
        return;
      }
      if (isSiteAttachmentUrl(trimmed)) {
        setGlobalNotice("正在准备下载附件…");
        void downloadAndOpenSiteAttachment(trimmed)
          .then((res) => {
            setGlobalNotice(`已保存并在文件夹中定位：${res.fileName}`);
          })
          .catch((err: unknown) => {
            if (err instanceof SiteError && err.isCancelled) {
              setGlobalNotice(null);
              return;
            }
            if (err instanceof SiteError && err.isAuthRequired) {
              if (!isAuthorized) {
                requestGuestLogin(
                  "登录后可下载社区附件",
                  "该附件仅对已登录成员开放，登录后即可下载查看"
                );
              } else {
                setGlobalNotice(err.message || "登录状态已过期，请重新登录");
              }
              return;
            }
            if (err instanceof SiteError && err.isVerification) {
              setGlobalNotice(err.message || "下载附件需要先完成站点安全验证");
              handleReactiveVerifyRef.current();
              return;
            }
            setGlobalNotice(extractTauriErrorMessage(err, "附件下载失败，请稍后重试"));
          });
        return;
      }
      if (trimmed === "https://linux.do/my/preferences" && communityOwner) {
        setCommunity({ page: "profile" });
        return;
      }
      const isForumSubdomain = /^https?:\/\/(?:[^/]+\.)?linux\.do(?:[:/?#]|$)/i.test(trimmed);
      if (!isForumSubdomain && !opts?.forceInApp && preferencesRef.current.openExternalLinksInAppWindow !== true) {
        void openUrl(trimmed);
        return;
      }
      if (isForumSubdomain) {
        recordApp(communityOwner, trimmed, opts?.appTitle);
      }
      const compact = Boolean(opts?.compact || (isForumSubdomain && isCompactForumPanelUrl(trimmed)));
      openInAppForumPanel(trimmed, isDark, compact ? { compact: true } : undefined).catch(() => {
        if (/^https?:\/\/connect\.linux\.do(?:[/?#]|$)/i.test(trimmed)) {
          setGlobalNotice("暂时无法打开 Connect，请稍后再试");
        } else {
          void openUrl(trimmed);
        }
      });
    },
    [navigateTopicLinkInReader, isDark, isAuthorized, requestGuestLogin, communityOwner, setCommunity, openFeature]
  );

  const {
    togglePinTopic,
    getPinnedDrawerAnchorRect,
    unpinTopic,
    movePinnedTopic,
  } = usePinnedTopics({
    pinnedTopicsRef,
    setPinnedTopics,
    normalizePinnedTopicList,
    maxPinnedTopics: MAX_PINNED_TOPICS,
    setGlobalNotice,
    categories,
    currentSort,
    topics,
    activeDetail,
    msgDetail,
    sidebarCollapsed,
    platform,
    getLeftPaneElement: () => leftPaneRef.current,
    splitWorkspace,
    feedCollapsed,
    readerCollapsed,
    isWideLayout,
  });

  // Stable refs & callbacks so React.memo (`FeedTopicRow`, `MemoizedCookedBody`) and
  // `TopicReaderPane`'s scroll `useEffect` never tear down on unrelated `App` re-renders (e.g. `setReadFloors`).
  const currentTabRef = useRef(currentTab);
  currentTabRef.current = currentTab;
  const openTopicRef = useRef(openTopic);
  openTopicRef.current = openTopic;

  const handleInspectUser = useCallback((uname: string) => {
    setInspectedUsername(uname);
  }, []);

  const handleInspectBadge = useCallback((b: GrantedBadge) => {
    setInspectedBadge(b);
  }, []);

  const handleOpenImageLightbox = useCallback(
    (src: string, gallery?: { images: string[]; index: number }) => {
      setLightboxState({
        src,
        images: gallery?.images,
        index: gallery?.index,
      });
    },
    []
  );

  /** 打开增强阅读弹窗：postNumber 为 0 表示按未读进度定位，null/undefined 表示从头打开。 */
  const openEnhancedTopic = useCallback(
    (tid: number, title?: string, postNumber?: number | null) => {
      if (!Number.isFinite(tid) || tid <= 0) return;
      const reader = enhancedReaderRef.current;
      const from = reader?.capture();
      if (reader && from?.topicId === tid && postNumber && postNumber > 0) {
        if (postNumber !== from.position.floor) reader.followFloorLink(postNumber);
        return;
      }
      setEnhancedTopic((prev) => ({
        history: prev && from ? [...prev.history.slice(-15), from] : [],
        topicId: tid,
        title: title?.trim() || undefined,
        targetPostNumber: postNumber ?? null,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
    },
    []
  );

  const goBackEnhancedTopic = useCallback(() => {
    setEnhancedTopic((current) => {
      const restore = current?.history.at(-1);
      if (!current || !restore) return current;
      return {
        topicId: restore.topicId,
        title: restore.title,
        targetPostNumber: restore.position.floor,
        nonce: current.nonce + 1,
        history: current.history.slice(0, -1),
        restore,
      };
    });
  }, []);

  const handleSelectTopicFromHomeWide = useCallback(
    (t: TopicSummary, resumeFloor?: number | null, opts?: { newTab?: boolean }) => {
      // 开启增强阅读后，首页宽屏阅读流点击话题改为弹窗速览。
      if (preferencesRef.current.enhanceReading === true) {
        openEnhancedTopic(t.id, t.title, resumeFloor ?? 0);
        return;
      }
      setHomeReaderHistory([]);
      void openTopicRef.current(t, {
        floor: resumeFloor ?? null,
        resumeTab: true,
        newTab: opts?.newTab,
      });
    },
    [openEnhancedTopic]
  );

  const handleSelectTopicFromHomeNarrow = useCallback(
    (t: TopicSummary, resumeFloor?: number | null, opts?: { newTab?: boolean }) => {
      // 开启增强阅读后，首页窄屏阅读流点击话题改为弹窗速览。
      if (preferencesRef.current.enhanceReading === true) {
        openEnhancedTopic(t.id, t.title, resumeFloor ?? 0);
        return;
      }
      setHomeReaderHistory([]);
      void openTopicRef.current(t, {
        floor: resumeFloor ?? null,
        resumeTab: true,
        newTab: opts?.newTab,
      });
    },
    [openEnhancedTopic]
  );

  const appendPostsToActiveReader = useCallback(
    (incoming: PostItemModel[], position: "before" | "after" | "replace") => {
      const isMessages = currentTabRef.current === "MESSAGES";
      const targetId = isMessages ? msgSummaryRef.current?.id : activeSummaryRef.current?.id;
      const updater = (prev: TopicDetailModel | null) => {
        if (!prev || prev.id !== targetId) return prev;
        if (position === "replace") return { ...prev, posts: incoming };
        const map = new Map(prev.posts.map((p) => [p.id, p]));
        for (const item of incoming) {
          map.set(item.id, mergePostPreservingBadges(map.get(item.id), item));
        }
        return {
          ...prev,
          posts: Array.from(map.values()).sort((a, b) => a.postNumber - b.postNumber),
        };
      };
      if (isMessages) setMsgDetail(updater);
      else setActiveDetail(updater);
    },
    []
  );

  const appendPostsToHomeReader = useCallback(
    (incoming: PostItemModel[], position: "before" | "after" | "replace") => {
      const targetId = activeSummaryRef.current?.id;
      setActiveDetail((prev) => {
        if (!prev || prev.id !== targetId) return prev;
        if (position === "replace") return { ...prev, posts: incoming };
        const map = new Map(prev.posts.map((p) => [p.id, p]));
        for (const item of incoming) {
          map.set(item.id, mergePostPreservingBadges(map.get(item.id), item));
        }
        return {
          ...prev,
          posts: Array.from(map.values()).sort((a, b) => a.postNumber - b.postNumber),
        };
      });
    },
    []
  );

  const updateActiveReaderDetail = useCallback(
    (updater: (prev: TopicDetailModel) => TopicDetailModel) => {
      if (currentTabRef.current === "MESSAGES") {
        setMsgDetail((prev) => (prev && prev.id === msgSummaryRef.current?.id ? updater(prev) : prev));
      } else {
        setActiveDetail((prev) => (prev && prev.id === activeSummaryRef.current?.id ? updater(prev) : prev));
      }
    },
    []
  );

  const updateHomeReaderDetail = useCallback(
    (updater: (prev: TopicDetailModel) => TopicDetailModel) => {
      setActiveDetail((prev) => (prev && prev.id === activeSummaryRef.current?.id ? updater(prev) : prev));
    },
    []
  );

  const removePostFromActiveReader = useCallback((postId: number, fallbackParentFloor?: number) => {
    const updater = (prev: TopicDetailModel | null) => {
      if (!prev) return prev;
      const removed = prev.posts.find((p) => p.id === postId);
      const parentFloor =
        removed?.replyToPostNumber && removed.replyToPostNumber > 0
          ? removed.replyToPostNumber
          : fallbackParentFloor;
      return {
        ...prev,
        postsCount: Math.max(1, prev.postsCount - 1),
        posts: prev.posts
          .filter((p) => p.id !== postId)
          .map((p) =>
            parentFloor && parentFloor > 0 && p.postNumber === parentFloor
              ? { ...p, replyCount: Math.max(0, p.replyCount - 1) }
              : p
          ),
      };
    };
    if (currentTabRef.current === "MESSAGES") setMsgDetail(updater);
    else setActiveDetail(updater);
  }, []);

  const removePostFromHomeReader = useCallback((postId: number, fallbackParentFloor?: number) => {
    setActiveDetail((prev) => {
      if (!prev) return prev;
      const removed = prev.posts.find((p) => p.id === postId);
      const parentFloor =
        removed?.replyToPostNumber && removed.replyToPostNumber > 0
          ? removed.replyToPostNumber
          : fallbackParentFloor;
      return {
        ...prev,
        postsCount: Math.max(1, prev.postsCount - 1),
        posts: prev.posts
          .filter((p) => p.id !== postId)
          .map((p) =>
            parentFloor && parentFloor > 0 && p.postNumber === parentFloor
              ? { ...p, replyCount: Math.max(0, p.replyCount - 1) }
              : p
          ),
      };
    });
  }, []);

  // Keep latest callbacks in refs so the mount-only Tauri event listener subscription NEVER tears down on filter/tab re-renders!
  const syncFromRustStateRef = useRef(syncFromRustState);
  syncFromRustStateRef.current = syncFromRustState;
  const loadFeedRef = useRef(loadFeed);
  loadFeedRef.current = loadFeed;
  const homeFeedVisible = inMainApp && currentTab === "HOME" && (isWideLayout ? !feedCollapsed : !narrowShowingReader);
  const recoveryRead = useRef<Promise<void>>(Promise.resolve());
  const recoveryStarted = useRef(0);
  // A native verified event and the manual click can describe the same round.
  // Resume the visible read first. Never hold its UI busy on background work.
  useEffect(() => {
    if (!lastVerifiedAtMs || !isAuthorized) return;
    const epoch = recoveryStarted.current;
    const round = recoveryRead.current;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const active = () => !disposed && !document.hidden && !manualVerifyInFlight.current &&
      round === recoveryRead.current && epoch === currentRecoveryEpoch();
    void round.then(() => {
      if (disposed) return;
      timer = setTimeout(async () => {
        if (!active()) return;
        await drainPendingMarkReads().catch(() => {});
        await chatList.drainPendingReads?.().catch(() => {});
        if (active()) timer = setTimeout(() => {
          if (active()) void flushTopicTimingsNow().catch(() => {});
        }, 1_200);
      }, 900);
    }).catch(() => {});
    return () => { disposed = true; clearTimeout(timer); };
  }, [lastVerifiedAtMs, isAuthorized, currentUser?.username]);

  const recoverVerifiedView = useRef<() => Promise<void>>(async () => {});
  recoverVerifiedView.current = async () => {
    if (!isAuthorized && !isGuestMode) return;
    const readerVisible = isWideLayout || narrowShowingReader;
    const blocked = verificationBlocked.current;
    const narrowReaderOverlay = !isWideLayout && narrowShowingReader;
    if ((readingForum || narrowReaderOverlay) && readerVisible &&
        blocked.reader && activeSummary && readerError && !readerLoading) {
      const epoch = currentRecoveryEpoch();
      await openTopic(activeSummary, { floor: targetFloor, inPlace: true, onlyOp: onlyOpFilter, summary: summaryFilter, forceRefresh: true, trackVisit: false });
      // Do not release a second blocked read until the visible reader has finished.
      if (epoch !== currentRecoveryEpoch() || blocked !== verificationBlocked.current || blocked.reader) return;
    }
    if (blocked.feed === "blocked" || blocked.more === "blocked") {
      if (!homeFeedVisible) {
        diagLog("INFO", "NETWORK", "HomeFeed", "站点验证已通过，列表显示时重试", `tab=${currentTab} read=${blocked.feed === "blocked" ? "feed" : "more"}`);
      }
      if (blocked.feed === "blocked") blocked.feed = "ready";
      if (blocked.more === "blocked") blocked.more = "ready";
    }
    if (!viewingChat && isWideLayout && currentTab === "MESSAGES" && blocked.message && msgSummary && msgReaderError && !msgReaderLoading) {
      await openMessageTopic(msgSummary, { floor: msgTargetFloor, inPlace: true, onlyOp: msgOnlyOp, summary: msgSummaryFilter, forceRefresh: true });
      return;
    }
    if (currentTab === "HOME" && homeFeedVisible) await retryVerifiedHomeFeed();
  };
  const bootRanRef = useRef(false);

  useEffect(() => {
    desktopScreenTrack.setAccountScope(
      isAuthorized && currentUser?.username ? currentUser.username : null
    );
  }, [isAuthorized, currentUser?.username]);

  useTauriEventBridge(
    {
      accountOwner,
      syncFromRustStateRef,
      browserAuthWatchdogRef,
      authPending,
      deferredGuest,
      previousAuth,
      manualVerifyInFlight,
      deferTimingsResume,
      recoveryStarted,
      recoveryRead,
      recoverVerifiedView,
      loadFeedRef,
      bootRanRef,
      setLoginHint,
      setAuthCompleting,
      setAuthStatusHint,
      setAuthModalStartAdding,
      setShowAuthModal,
      setShowQrLoginModal,
      setQrLoginInitialMode,
      setGuestPrompt,
      setGlobalNotice,
      setCfAttentionDismissed,
      setReadingSyncVerifyNeeded,
      setReadingSyncDismissed,
      setLastVerifiedAtMs,
      setIsGuestMode,
      setSiteWindowRescue,
      setRescueSwitching,
      setPreferences,
      setQrDeepLinkPrefill,
      setUpdateProgress,
      setWindowFocusedState,
      dispatchVerification,
      launchOrAppendComposer,
      onOpenMessagesFromNotification: (routeTab, options) => {
        if (!options?.trustedAuth && !isAuthorizedRef.current) return;
        const mapped: "NOTIFICATIONS" | "PM" | "CHAT" =
          routeTab === "pm" ? "PM" : routeTab === "chat" ? "CHAT" : "NOTIFICATIONS";
        setShowGlobalSearch(false);
        setInspectedUsername(null);
        setInspectedBadge(null);
        setShowSiteBadgesModal(false);
        setLightboxState(null);
        setEnhancedTopic(null);
        setCommunity(null);
        setCurrentTab("MESSAGES");
        setNarrowShowingReader(false);
        setFeedCollapsed(false);
        if (mapped === "CHAT") {
          setChatChannel(undefined);
          openChat();
        } else {
          setChatOpen(false);
          setRequestedMessagesSubTab(mapped);
        }
        requestMessagesTabTap();
      },
    },
    composerReq
  );

  // Automatically unmount background animated avatars / halos & suspend background blurs
  // whenever any blocking overlay modal (composer, search, chat/community, profile, badges, auth, lightbox) is open.
  const hasBlockingOverlay = Boolean(
    composerReq ||
      showGlobalSearch ||
      community ||
      // 增强阅读弹窗打开时也视为阻塞浮层，暂停背景动画与模糊效果。
      enhancedTopic ||
      inspectedUsername ||
      showSiteBadgesModal ||
      inspectedBadge ||
      showAuthModal ||
      showQrLoginModal ||
      lightboxState
  );
  useEffect(() => {
    setModalMotionPaused(hasBlockingOverlay, "app-overlay");
    return () => {
      setModalMotionPaused(false, "app-overlay");
    };
  }, [hasBlockingOverlay]);

  useEffect(() => {
    let lastTypingEmitAt = 0;
    const isEditableTarget = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      if (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.isContentEditable) {
        return true;
      }
      if (typeof el.closest !== "function") return false;
      return Boolean(el.closest('textarea, input, [contenteditable="true"]'));
    };
    const noteTyping = (ev: Event) => {
      // Rust already knows `ui_composer_open = true` while ComposerModal is open; skip redundant per-keystroke IPC.
      if (composerReqRef.current) return;
      const now = Date.now();
      if (now - lastTypingEmitAt < 1200) return;
      if (!isEditableTarget(ev.target)) return;
      lastTypingEmitAt = now;
      emit("lindo://ui-activity", { typingActive: true }).catch(() => {});
    };
    const onCompStart = (ev: CompositionEvent) => {
      if (composerReqRef.current) return;
      if (!isEditableTarget(ev.target)) return;
      lastTypingEmitAt = Date.now();
      emit("lindo://ui-activity", { imeComposing: true, typingActive: true }).catch(() => {});
    };
    const onCompEnd = (ev: CompositionEvent) => {
      if (composerReqRef.current) return;
      if (!isEditableTarget(ev.target)) return;
      lastTypingEmitAt = Date.now();
      emit("lindo://ui-activity", { imeComposing: false, typingActive: true }).catch(() => {});
    };
    const onVisibilityOrFocus = () => {
      emit("lindo://ui-activity", {
        windowVisible: typeof document !== "undefined" ? !document.hidden : true,
      }).catch(() => {});
    };
    window.addEventListener("keydown", noteTyping, true);
    window.addEventListener("input", noteTyping, true);
    window.addEventListener("compositionstart", onCompStart, true);
    window.addEventListener("compositionend", onCompEnd, true);
    document.addEventListener("visibilitychange", onVisibilityOrFocus);
    window.addEventListener("focus", onVisibilityOrFocus);
    return () => {
      window.removeEventListener("keydown", noteTyping, true);
      window.removeEventListener("input", noteTyping, true);
      window.removeEventListener("compositionstart", onCompStart, true);
      window.removeEventListener("compositionend", onCompEnd, true);
      document.removeEventListener("visibilitychange", onVisibilityOrFocus);
      window.removeEventListener("focus", onVisibilityOrFocus);
    };
  }, []);

  const signalUnreadNotificationsRefresh = useCallback((prevUnread: number, nextUnread: number) => {
    if (nextUnread <= 0) return;
    const cachedUnread = getShortCachedUnreadCount();
    if (nextUnread > prevUnread || (cachedUnread !== null && cachedUnread < nextUnread)) {
      if (cachedUnread !== nextUnread) invalidateNotificationShortCache();
      requestNotifRefresh();
    }
  }, []);

  // Sync initial session profile & unread count only after initial home feed succeeds (`homeReady`),
  // preventing cold-start request stampedes if the primary feed hits a Cloudflare challenge or network error.
  useEffect(() => {
    if (!bootstrapped || !inMainApp || !isAuthorized) {
      if (!isAuthorized) {
        initialSessionSyncedAccountRef.current = null;
      }
      return;
    }
    if (!homeReady) return;
    const accountKey = currentUser?.username ?? "__authorized__";
    if (initialSessionSyncedAccountRef.current === accountKey) return;
    initialSessionSyncedAccountRef.current = accountKey;
    lastUnreadSyncAtRef.current = Date.now();
    if (performance.now() < browserLoginUntil.current) return;
    let cancelled = false;
    const prevUnread = getForumBadges().notifications;
    refreshCurrentUserSession(() => !cancelled)
      .then(({ profile }) => {
        if (cancelled) return;
        lastUnreadSyncAtRef.current = Date.now();
        if (profile) {
          initialSessionSyncedAccountRef.current = profile.username;
          setHomeReadyAccount(profile.username);
          setIsAuthorized(true);
          setCurrentUser(profile);
          signalUnreadNotificationsRefresh(prevUnread, getForumBadges().notifications);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [bootstrapped, inMainApp, isAuthorized, homeReady, currentUser?.username, signalUnreadNotificationsRefresh]);

  // Load site category catalog calmly after main feed boots (`homeReady`, single-flight + 5-min TTL inside api.ts)
  useEffect(() => {
    if (!bootstrapped || !inMainApp || !homeReady || authCompleting || switchingBusy) return;
    const timer = setTimeout(() => {
      fetchSiteCategories(false, currentUser?.username ?? "", currentUser?.trustLevel ?? null)
        .then(rows => { if (accountOwner.current === (currentUser?.username ?? null)) setCategories(rows); })
        .catch(() => {});
    }, 900);
    return () => clearTimeout(timer);
  }, [bootstrapped, inMainApp, homeReady, isAuthorized, currentUser?.username, currentUser?.trustLevel, authCompleting, switchingBusy]);

  // The current username is part of the follow feed URL.
  useEffect(() => {
    if (!bootstrapped || !inMainApp) return;
    loadFeed();
  }, [bootstrapped, inMainApp, loadFeed, isAuthorized]);

  const resumedTarget = useRef<GuestTarget | undefined>(undefined);
  useEffect(() => {
    if (!resumeAfterLogin || !isAuthorized || switchingBusy || authCompleting) return;
    const target = resumeAfterLogin;
    if (resumedTarget.current !== target) {
      resumedTarget.current = target;
      if (target.kind === "pm") {
        setResumeAfterLogin(undefined);
        if (target.recipient.toLowerCase() !== currentUser?.username?.toLowerCase()) {
          setPendingPmRecipient(target.recipient);
          setNarrowShowingReader(false);
          setCurrentTab("MESSAGES");
        } else setGlobalNotice("不能向自己发送私信");
      } else if (target.kind === "chat") {
        setResumeAfterLogin(undefined);
        if (target.recipient.toLowerCase() !== currentUser?.username?.toLowerCase()) {
          void handleStartDirectChat(target.recipient).catch((err: any) => {
            setGlobalNotice(err?.message || "无法向该用户发起聊天");
          });
        } else setGlobalNotice("不能向自己发起一对一聊天");
      } else if (target.kind === "new") {
        setResumeAfterLogin(undefined);
        launchOrAppendComposer({action:"NEW_TOPIC", initialCategoryId:selectedCategoryId ?? undefined});
      } else if ("topic" in target) {
        openTopicById(target.topic, "话题 #"+target.topic, target.floor, true);
        if(target.kind === "reader") setResumeAfterLogin(undefined);
      }
      return;
    }
    if (target.kind !== "reply" || readerLoading) return;
    if (readerError || !visibleReader.current || target.topic !== activeSummary?.id) {
      setResumeAfterLogin(undefined);
      return;
    }
    if (activeDetail?.id !== target.topic) return;
    setResumeAfterLogin(undefined);
    const post = activeDetail.posts.find(p=>p.id===target.post && p.postNumber===target.floor);
    if (activeDetail.closed || activeDetail.archived || activeDetail.archetype==="private_message" || (target.post && !post)) {
      setGlobalNotice("暂时无法回复原楼层，请确认帖子状态");
      return;
    }
    launchOrAppendComposer({action:"REPLY", topicId:target.topic, topicTitle:activeDetail.title,
      replyToPostNumber:post?.postNumber,replyToUsername:post?.username,
      replyQuote:target.quote && post ? '[quote="'+post.username+', post:'+post.postNumber+', topic:'+target.topic+'"]\n'+target.quote+'\n[/quote]\n' : undefined});
  }, [resumeAfterLogin, isAuthorized, currentUser?.username, switchingBusy, authCompleting, activeSummary, activeDetail, readerError, readerLoading, launchOrAppendComposer, openTopicById, selectedCategoryId]);

  // Calmly auto-open first regular topic on wide screen HOME without firing cold-start visit-tracking burst
  useEffect(() => {
    if (inMainApp && isWideLayout && !homeReaderManuallyCollapsedRef.current && preferences.autoOpenFirstTopic === true && !homeReaderClosed.current && !activeSummary && topics.length > 0 && currentTab === "HOME") {
      const first = topics.find((t) => !t.pinned) ?? topics[0];
      if (!first || resumeAfterLogin || (!isAuthorized && !categories.some(c=>c.id===first.categoryId&&!c.readRestricted))) return;
      const timer = setTimeout(() => {
        if (!homeReaderClosed.current && !homeReaderManuallyCollapsedRef.current) void openTopic(first, { trackVisit: false, resumeTab: true });
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [inMainApp, isWideLayout, homeReaderCollapsed, preferences.autoOpenFirstTopic, activeSummary, topics, currentTab, openTopic, isAuthorized, categories, resumeAfterLogin]);

  const deferHomePoll = !homeReady || switchingBusy || authCompleting || verifyActive || pauseTimings ||
    hasBlockingOverlay || (visibleReader.current && (readerLoading || readerErrorIsChallenge429));
  const feedPollCtxRef = useRef({
    currentTab,
    currentSort,
    latestSubFilter,
    selectedCategoryId,
    selectedTag,
    topics,
    isAuthorized,
    feedError,
    deferHomePoll,
    readerRetryAt,
    feedLoading,
    loadingMoreTopics,
  });
  feedPollCtxRef.current = {
    currentTab,
    currentSort,
    latestSubFilter,
    selectedCategoryId,
    selectedTag,
    topics,
    isAuthorized,
    feedError,
    deferHomePoll,
    readerRetryAt,
    feedLoading,
    loadingMoreTopics,
  };

  const checkPendingNewFeedSilently = useCallback(async (source: "resume" | "interval" | "home") => {
    if (document.hidden || backgroundPollInFlightRef.current || manualVerifyInFlight.current) return;
    const ctx = feedPollCtxRef.current;
    const now = Date.now();
    const schedule = feedPollSchedule.current;
    const lastSync = Math.max(lastFeedSyncedAtRef.current, pendingFeedRef.current.fetchedAtMs);
    if (ctx.deferHomePoll || ctx.readerRetryAt > now || (visibleReader.current && verificationBlocked.current.reader) ||
        now < schedule.resumeAt || now < schedule.retryAt || now - lastSync < 60_000) return;
    if (
      ctx.currentTab !== "HOME" ||
      (ctx.currentSort === "latest" && ctx.latestSubFilter !== "activity") ||
      (ctx.currentSort !== "latest" &&
        ctx.currentSort !== "new" &&
        ctx.currentSort !== "unread")
    ) {
      return;
    }
    const allowEmptyCurrent =
      (ctx.currentSort === "new" || ctx.currentSort === "unread") && feedLoadedOnceRef.current;
    if (
      ctx.feedLoading ||
      ctx.loadingMoreTopics ||
      ctx.feedError ||
      (ctx.topics.length === 0 && !allowEmptyCurrent)
    ) {
      return;
    }
    const genBefore = feedGenerationRef.current;
    backgroundPollInFlightRef.current = true;
    recordBreadcrumb("Feed", "backgroundCheck(" + source + ")");
    try {
      const latest = await fetchTopicFeed({
        sort: ctx.currentSort,
        page: 0,
        categoryId: ctx.selectedCategoryId,
        tag: ctx.selectedTag,
        background: true,
      });
      if (genBefore !== feedGenerationRef.current) return;
      schedule.failures = 0;
      schedule.retryAt = Date.now() + 60_000;
      const latestCtx = feedPollCtxRef.current;
      if (
        !latestCtx.feedLoading &&
        !latestCtx.loadingMoreTopics &&
        latestCtx.currentSort === ctx.currentSort &&
        latestCtx.selectedCategoryId === ctx.selectedCategoryId &&
        latestCtx.selectedTag === ctx.selectedTag &&
        (latestCtx.topics.length > 0 || allowEmptyCurrent) &&
        latest.topics.length > 0
      ) {
        const nowMs = Date.now();
        lastFeedSyncedAtRef.current = nowMs;
        const newTopicsOnly =
          latestCtx.currentSort === "latest" &&
          preferencesRef.current.pendingFeedNewTopicsOnly === true;
        setPendingFeed((prev) =>
          evaluatePendingFeedPoll(prev, latestCtx.topics, latest.topics, nowMs, {
            allowEmptyCurrent,
            newTopicsOnly,
            baselineMaxTopicId: baselineMaxTopicIdRef.current,
          })
        );
      }
      // 未读消息角标由独立前景同步循环维护（覆盖全部 Tab、90s 稳态轮询与窗口焦点 1.5s 避让补检），此处不再重复请求 current.json
    } catch (err) {
      if (genBefore !== feedGenerationRef.current) return;
      // A failed check leaves the feed stale. All three passive triggers must
      // still honor its backoff. A manual refresh goes through loadFeed.
      schedule.failures = Math.min(4, schedule.failures + 1);
      const wait = Math.min(300_000, 60_000 * 2 ** (schedule.failures - 1));
      const serverWait = err instanceof SiteError ? err.retryAfterMs : 0;
      schedule.retryAt = Date.now() + Math.max(wait, serverWait);
      recordBreadcrumb("Feed", "backgroundDeferred(" + source + ", waitMs=" + Math.max(wait, serverWait) + ")");
    } finally {
      backgroundPollInFlightRef.current = false;
    }
  }, []);

  const messageSyncOwner = useRef("");
  messageSyncOwner.current = !pauseMessageSync && homeReady ? communityOwner : "";
  const syncUnreadNotificationsSilently = useCallback(
    async (opts?: { minIntervalMs?: number; force?: boolean; allowHidden?: boolean }) => {
      const owner = messageSyncOwner.current;
      if (!owner || !inMainApp || !feedPollCtxRef.current.isAuthorized) return;
      if (!opts?.allowHidden && typeof document !== "undefined" && document.hidden) return;
      if (unreadSyncInFlightRef.current) {
        if (opts?.force) {
          pendingForcedUnreadSyncRef.current = true;
        }
        return;
      }
      const minIntervalMs = opts?.minIntervalMs ?? DESKTOP_UNREAD_FOCUS_MIN_INTERVAL_MS;
      const now = Date.now();
      if (unreadSyncServerRetryAtRef.current > now) {
        return;
      }
      if (!opts?.force && unreadSyncRetryAtRef.current > now) {
        return;
      }
      if (!opts?.force && lastUnreadSyncAtRef.current > 0 && now - lastUnreadSyncAtRef.current < minIntervalMs) {
        return;
      }
      unreadSyncInFlightRef.current = true;
      let syncSucceeded = false;
      try {
        const prevUnread = getForumBadges().notifications;
        const me = await refreshCurrentUserSession(() => owner === messageSyncOwner.current);
        if (owner !== messageSyncOwner.current) return;
        syncSucceeded = true;
        lastUnreadSyncAtRef.current = Date.now();
        unreadSyncConsecutiveFailuresRef.current = 0;
        unreadSyncRetryAtRef.current = 0;
        unreadSyncServerRetryAtRef.current = 0;
        if (me.profile) {
          signalUnreadNotificationsRefresh(prevUnread, getForumBadges().notifications);
        }
      } catch (err) {
        if (owner !== messageSyncOwner.current) return;
        const failedAt = Date.now();
        if (err instanceof SiteError && err.isLocalCooldown) {
          // Local post-verify quiet window or passive bridge deferral is NOT a server error:
          // reschedule calmly right after the local window instead of locking out for 60-300s.
          const localDeferMs = Math.min(Math.max(err.localCooldownMs || 3_000, 1_500), 31_000) + 200;
          unreadSyncRetryAtRef.current = failedAt + localDeferMs;
          unreadSyncServerRetryAtRef.current = 0;
        } else {
          lastUnreadSyncAtRef.current = failedAt;
          const failures = Math.min(unreadSyncConsecutiveFailuresRef.current + 1, 4);
          unreadSyncConsecutiveFailuresRef.current = failures;
          const expBackoff = Math.min(
            DESKTOP_UNREAD_BACKOFF_MAX_MS,
            DESKTOP_UNREAD_BACKOFF_BASE_MS * 2 ** (failures - 1)
          );
          const serverRetryMs = err instanceof SiteError && err.retryAfterMs > 0 ? err.retryAfterMs : 0;
          const retryUntil = failedAt + Math.max(expBackoff, serverRetryMs);
          unreadSyncRetryAtRef.current = retryUntil;
          if (
            err instanceof SiteError &&
            (err.status === 429 || err.retryAfterMs > 0 || err.isChallenge429)
          ) {
            unreadSyncServerRetryAtRef.current = retryUntil;
          }
        }
      } finally {
        unreadSyncInFlightRef.current = false;
        if (pendingForcedUnreadSyncRef.current) {
          pendingForcedUnreadSyncRef.current = false;
          const nowAfter = Date.now();
          if (
            syncSucceeded &&
            owner === messageSyncOwner.current &&
            unreadSyncRetryAtRef.current <= nowAfter &&
            unreadSyncServerRetryAtRef.current <= nowAfter
          ) {
            void syncUnreadNotificationsSilently({ force: true, allowHidden: true });
          }
        }
      }
    },
    [inMainApp, signalUnreadNotificationsRefresh]
  );

  // Adaptive unread-notification sync across ALL tabs:
  // - 90s reconciliation when Discourse MessageBus long-polling is live (`!topicFallbackNeeded`)
  // - 30s foreground fallback when MessageBus is unavailable/suspended
  // - 60s calm background sync while hidden/minimized so desktop OS notifications still deliver
  // - 1.5s-deferred window focus/visibility check (10s dedupe) to catch fresh messages promptly without bursts
  useEffect(() => {
    if (!inMainApp || !isAuthorized || !homeReady) return;
    const ownerNorm = (currentUser?.username || "").trim().toLowerCase();
    unreadSyncConsecutiveFailuresRef.current = 0;
    unreadSyncRetryAtRef.current = 0;
    if (unreadSyncServerRetryOwnerRef.current !== ownerNorm) {
      unreadSyncServerRetryOwnerRef.current = ownerNorm;
      unreadSyncServerRetryAtRef.current = 0;
    }
    let focusDelayTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const currentIntervalMs = () => {
      if (typeof document !== "undefined" && document.hidden) {
        return DESKTOP_UNREAD_BACKGROUND_POLL_INTERVAL_MS;
      }
      return discourseMessageBus.topicFallbackNeeded
        ? DESKTOP_UNREAD_POLL_INTERVAL_MS
        : DESKTOP_UNREAD_POLL_LIVE_FALLBACK_INTERVAL_MS;
    };
    const schedule = () => {
      if (disposed) return;
      clearTimeout(timer);
      const interval = currentIntervalMs();
      const due = Math.max(lastUnreadSyncAtRef.current + interval, unreadSyncRetryAtRef.current);
      timer = setTimeout(async () => {
        await syncUnreadNotificationsSilently({
          minIntervalMs: currentIntervalMs(),
          allowHidden: true,
        });
        schedule();
      }, Math.max(5_000, due - Date.now()));
    };
    schedule();
    const onForeground = () => {
      clearTimeout(timer);
      if (focusDelayTimer) clearTimeout(focusDelayTimer);
      schedule();
      if (typeof document !== "undefined" && document.hidden) return;
      focusDelayTimer = setTimeout(() => {
        focusDelayTimer = null;
        void syncUnreadNotificationsSilently({ minIntervalMs: DESKTOP_UNREAD_FOCUS_MIN_INTERVAL_MS });
      }, DESKTOP_UNREAD_FOCUS_DELAY_MS);
    };
    window.addEventListener("focus", onForeground);
    document.addEventListener("visibilitychange", onForeground);
    return () => {
      disposed = true;
      clearTimeout(timer);
      if (focusDelayTimer) clearTimeout(focusDelayTimer);
      window.removeEventListener("focus", onForeground);
      document.removeEventListener("visibilitychange", onForeground);
    };
  }, [inMainApp, isAuthorized, homeReady, currentUser?.username, syncUnreadNotificationsSilently]);

  // Disciplined Discourse MessageBus live subscription for near-real-time notifications & active topic updates
  useEffect(() => {
    if (!inMainApp || !isAuthorized || !homeReady || !currentUser?.userId) return;
    if (lastMessageBusUserIdRef.current !== currentUser.userId) {
      lastMessageBusUserIdRef.current = currentUser.userId;
      discourseMessageBus.resetForSession();
    }
    const ownerLower = (currentUser.username || "").trim().toLowerCase();
    const unsubNotif = discourseMessageBus.subscribe(
      `/notification/${currentUser.userId}`,
      (payload: any) => {
        const rawLast = payload?.last_notification?.notification ?? payload?.last_notification;
        if (rawLast && typeof rawLast === "object") {
          const nId = Number(rawLast.id ?? 0);
          if (rawLast.read === true) {
            if (
              latestPushNotifRef.current?.owner === ownerLower &&
              latestPushNotifRef.current.id === nId
            ) {
              latestPushNotifRef.current = null;
            }
          } else if (rawLast.read === false && Number.isSafeInteger(nId) && nId > 0 && ownerLower) {
            const nType = Number(rawLast.notification_type ?? 0);
            const isPmRow =
              rawLast.is_private_message === true ||
              rawLast.topic_archetype === "private_message" ||
              nType === 6 ||
              nType === 7;
            const cur = latestPushNotifRef.current;
            if (!isPmRow && (!cur || cur.owner !== ownerLower || nId >= cur.id)) {
              const decodePlain = (s: string) =>
                s
                  .replace(/<[^>]+>/g, "")
                  .replace(/&quot;/g, '"')
                  .replace(/&#34;/g, '"')
                  .replace(/&apos;/g, "'")
                  .replace(/&#39;/g, "'")
                  .replace(/&#x27;/gi, "'")
                  .replace(/&lt;/g, "<")
                  .replace(/&gt;/g, ">")
                  .replace(/&amp;/g, "&")
                  .trim();
              const d = rawLast.data && typeof rawLast.data === "object" ? rawLast.data : {};
              const actor = String(
                d.display_username || d.original_username || rawLast.acting_user_name || ""
              ).trim();
              const plainTopic = decodePlain(String(d.topic_title || ""));
              const plainFancy = decodePlain(String(rawLast.fancy_title || ""));
              const title = plainTopic || plainFancy;
              const nextSeq = (latestPushNotifRef.current?.seq ?? 0) + 1;
              latestPushNotifRef.current = { owner: ownerLower, id: nId, actor, title, seq: nextSeq };
              setPushNotifSeq((s) => s + 1);
            }
          }
        }
        // Push totals can describe a read we have already applied locally.
        invalidateNotificationShortCache();
        void syncUnreadNotificationsSilently({ force: true, allowHidden: true });
      }
    );
    return () => {
      unsubNotif();
    };
  }, [inMainApp, isAuthorized, homeReady, currentUser?.userId, currentUser?.username, syncUnreadNotificationsSilently]);

  // Leave the first seconds after resume to visible reads. A simultaneous
  // interval or HOME event goes through the same freshness and retry checks.
  useEffect(() => {
    if (!inMainApp) return;
    let resumeTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setInterval(() => { void checkPendingNewFeedSilently("interval"); }, 75_000);
    const onVisibility = () => {
      clearTimeout(resumeTimer);
      if (document.hidden) return;
      feedPollSchedule.current.resumeAt = Date.now() + 3_000;
      resumeTimer = setTimeout(() => { void checkPendingNewFeedSilently("resume"); }, 3_000);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      clearTimeout(resumeTimer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [inMainApp, checkPendingNewFeedSilently]);

  // Auto-heal an empty Home Feed stuck on a plain transport/offline error (e.g. VPN/TUN utun4 blip
  // while window was hidden) upon window return, browser `online`, or debounced route update.
  // Strictly excluded when blocked by CF verification, challenge-429, or server Retry-After cooldown.
  const offlineAutoHealRef = useRef({ attempts: 0, lastAtMs: 0 });
  useEffect(() => {
    if (topics.length > 0 || !feedError) {
      offlineAutoHealRef.current.attempts = 0;
    }
  }, [topics.length, feedError]);
  useEffect(() => {
    if (!inMainApp) return;
    let healTimer: ReturnType<typeof setTimeout> | undefined;
    let unsubEch: (() => void) | undefined;
    let cancelled = false;
    const tryAutoHealOfflineFeed = (resetAttempts: boolean, delayMs: number) => {
      if (resetAttempts) {
        offlineAutoHealRef.current.attempts = 0;
      }
      clearTimeout(healTimer);
      healTimer = setTimeout(() => {
        if (cancelled || (typeof document !== "undefined" && document.hidden)) return;
        const ctx = feedPollCtxRef.current;
        const now = Date.now();
        if (
          ctx.currentTab !== "HOME" ||
          ctx.topics.length > 0 ||
          !ctx.feedError ||
          ctx.feedLoading ||
          verificationBlocked.current.feed === "blocked" ||
          feedErrorIsChallenge429 ||
          pauseTimings ||
          manualVerifyInFlight.current ||
          now < feedRetryAt
        ) {
          return;
        }
        if (
          offlineAutoHealRef.current.attempts >= 3 ||
          now - offlineAutoHealRef.current.lastAtMs < 5_000
        ) {
          return;
        }
        offlineAutoHealRef.current.attempts += 1;
        offlineAutoHealRef.current.lastAtMs = now;
        void loadFeed({ reason: "auto_recover", bypassShortCache: true });
      }, delayMs);
    };
    const onForegroundReturn = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      tryAutoHealOfflineFeed(false, 350);
    };
    const onBrowserOnline = () => {
      tryAutoHealOfflineFeed(true, 1_500);
    };
    document.addEventListener("visibilitychange", onForegroundReturn);
    window.addEventListener("focus", onForegroundReturn);
    window.addEventListener("online", onBrowserOnline);
    void listen("lindo://ech-updated", () => {
      if (!cancelled) tryAutoHealOfflineFeed(true, 1_800);
    }).then((fn) => {
      if (cancelled) fn();
      else unsubEch = fn;
    });
    return () => {
      cancelled = true;
      clearTimeout(healTimer);
      unsubEch?.();
      document.removeEventListener("visibilitychange", onForegroundReturn);
      window.removeEventListener("focus", onForegroundReturn);
      window.removeEventListener("online", onBrowserOnline);
    };
  }, [inMainApp, feedErrorIsChallenge429, pauseTimings, feedRetryAt, loadFeed]);

  // Also check quietly when switching back to HOME tab after >= 60s
  useEffect(() => {
    if (!inMainApp || !homeReady || currentTab !== "HOME") return;
    const latestSyncOrPollMs = Math.max(
      lastFeedSyncedAtRef.current,
      pendingFeedRef.current.fetchedAtMs
    );
    if (Date.now() - latestSyncOrPollMs >= 60000) {
      const t = setTimeout(() => {
        void checkPendingNewFeedSilently("home");
      }, 450);
      return () => clearTimeout(t);
    }
  }, [inMainApp, currentTab, homeReady, checkPendingNewFeedSilently]);

  const applyPendingNewTopicsNow = useCallback(() => {
    const nowMs = Date.now();
    const snapshot = pendingFeedRef.current;
    setPendingFeed(createEmptyPendingFeedSnapshot());
    const decision = resolvePendingFeedApply(snapshot, feedPollCtxRef.current.topics, nowMs);
    if (decision.kind === "fetch_live") {
      void loadFeed();
      return;
    }
    feedGenerationRef.current += 1;
    setLoadingMoreTopics(false);
    const nextMax = Math.max(
      baselineMaxTopicIdRef.current,
      computeMaxTopicId(decision.nextTopics)
    );
    baselineMaxTopicIdRef.current = nextMax;
    setBaselineMaxTopicId(nextMax);
    setTopics(decision.nextTopics);
    if (decision.resetPageToZero) {
      setFeedPage(0);
    }
    setHasMoreTopics(true);
    lastFeedSyncedAtRef.current = nowMs;
  }, [loadFeed]);

  const handleSelectSort = useCallback(
    (nextSort: FeedSort) => {
      if (nextSort === currentSort) {
        if (pendingNewCount > 0) {
          applyPendingNewTopicsNow();
        } else {
          markManualRetryIntent();
          void loadFeed({ reason: "manual", bypassShortCache: true });
        }
        return;
      }
      if (nextSort !== "top") {
        setCustomTopUiOpen(false);
        setCustomTopAppliedRange(null);
      }
      feedLoadedOnceRef.current = false;
      recordBreadcrumb("UI", `filterSort(${nextSort})`);
      setLatestSubFilter("activity");
      setCurrentSort(nextSort);
    },
    [currentSort, pendingNewCount, applyPendingNewTopicsNow, loadFeed]
  );

  const handleSelectLatestSubFilter = useCallback((next: LatestFeedSubFilter) => {
    setLatestSubFilter((prev) => (prev === next ? prev : next));
  }, []);

  const handleSelectTopPeriod = useCallback((period: TopPeriod) => {
    setCustomTopUiOpen(false);
    setCustomTopAppliedRange(null);
    setTopPeriod(period);
  }, []);

  const handleToggleCustomTopMode = useCallback(
    (open: boolean) => {
      if (open && !isAuthorized) {
        requestGuestLogin(
          "登录后按自定义日期排行",
          "自定义时间段热门排行依赖站内高级检索，登录 LINUX DO 账号后即可使用"
        );
        return;
      }
      setCustomTopUiOpen(open);
      if (!open && customTopAppliedRange) {
        setCustomTopAppliedRange(null);
      }
    },
    [isAuthorized, requestGuestLogin, customTopAppliedRange]
  );

  const handleApplyCustomTopRange = useCallback(
    (range: CustomTopDateRange) => {
      if (!isAuthorized) {
        requestGuestLogin(
          "登录后按自定义日期排行",
          "自定义时间段热门排行依赖站内高级检索，登录 LINUX DO 账号后即可使用"
        );
        return;
      }
      setCustomTopUiOpen(true);
      setCustomTopAppliedRange({ ...range });
    },
    [isAuthorized, requestGuestLogin]
  );

  const handleRequestCustomTopGuestLogin = useCallback(() => {
    requestGuestLogin(
      "登录后按自定义日期排行",
      "自定义时间段热门排行依赖站内高级检索，登录 LINUX DO 账号后即可使用"
    );
  }, [requestGuestLogin]);

  const showSidebarToggleButton = preferences.showSidebarToggleButton === true;
  const showTopHeaderToggleButton = preferences.showTopHeaderToggleButton === true;
  useEffect(() => {
    if (!showSidebarToggleButton && sidebarCollapsed) {
      setSidebarCollapsed(false);
    }
  }, [showSidebarToggleButton, sidebarCollapsed]);
  useEffect(() => {
    if (!showTopHeaderToggleButton && homeTopHeaderCollapsed) {
      setHomeTopHeaderCollapsed(false);
    }
  }, [showTopHeaderToggleButton, homeTopHeaderCollapsed]);

  const hasDetail = viewingChat
    ? !!chatChannel
    : (profileWorkbenchActive && Boolean(profilePreviewDraft)) || !!visibleTopic;
  const canToggleFeed = splitWorkspace && (feedCollapsed || hasDetail);
  // A collapsed Discover reader is unmounted. Keep its reopen control reachable
  // without mounting or polling the hidden reader.
  const canToggleReader = splitWorkspace || (isWideLayout && currentTab === "DISCOVER");
  useEffect(() => {
    if (feedCollapsed && splitWorkspace && !hasDetail) {
      setFeedCollapsed(false);
    }
  }, [feedCollapsed, splitWorkspace, hasDetail]);
  const lastMouseSideToggleAtRef = useRef(0);
  const toggleFeedCollapse = useCallback(() => {
    if (!canToggleFeed) return;
    triggerPaneAnim("feed");
    setReaderCollapsed(false);
    setFeedCollapsed((prev) => !prev);
  }, [canToggleFeed, triggerPaneAnim, setReaderCollapsed]);
  const toggleReaderCollapse = useCallback(() => {
    if (!canToggleReader) return;
    triggerPaneAnim("reader");
    setFeedCollapsed(false);
    setReaderCollapsed(!readerCollapsedRef.current);
  }, [canToggleReader, triggerPaneAnim, setReaderCollapsed]);

  const foldSplitDirection = useCallback(
    (direction: "left" | "right") => {
      if (direction === "left") {
        if (readerCollapsedRef.current) {
          triggerPaneAnim("reader");
          setReaderCollapsed(false);
        } else if (!feedCollapsedRef.current && canToggleFeed) {
          triggerPaneAnim("feed");
          setReaderCollapsed(false);
          setFeedCollapsed(true);
        }
      } else {
        if (feedCollapsedRef.current) {
          triggerPaneAnim("feed");
          setFeedCollapsed(false);
        } else if (!readerCollapsedRef.current && canToggleReader) {
          triggerPaneAnim("reader");
          setFeedCollapsed(false);
          setReaderCollapsed(true);
        }
      }
    },
    [canToggleFeed, canToggleReader, triggerPaneAnim, setReaderCollapsed]
  );

  // Global keyboard shortcuts
  useEffect(() => {
    ensureGlobalImeTracking();
    const isEditableNode = (node: EventTarget | null): boolean => {
      if (!(node instanceof HTMLElement)) return false;
      const tag = node.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      if (node.isContentEditable) return true;
      return Boolean(node.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'));
    };
    const hasBlockingOverlay = Boolean(
      composerReq ||
        showGlobalSearch ||
        lightboxState ||
        // 增强阅读弹窗打开期间屏蔽全局右键/快捷键行为。
        enhancedTopic ||
        showAuthModal ||
        showQrLoginModal ||
        showLogoutConfirm ||
        showCloseAllTabsConfirm ||
        showSiteBadgesModal ||
        inspectedUsername ||
        inspectedBadge ||
        guestPrompt ||
        betaModalInfo ||
        community ||
        feature
    );
    const hasOpenNativeDialog = () =>
      typeof document !== "undefined" && Boolean(document.querySelector("dialog[open]"));
    const hasVisibleAriaModal = () =>
      typeof document !== "undefined" &&
      Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"]')).some((el) => {
        if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
        let cur: HTMLElement | null = el;
        while (cur && cur !== document.body) {
          if (cur.hidden || cur.style.display === "none" || cur.style.visibility === "hidden") {
            return false;
          }
          cur = cur.parentElement;
        }
        return true;
      });
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposingEvent(e)) return;
      const mod = e.metaKey || e.ctrlKey;
      if (
        e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.shiftKey &&
        matchesShortcutKey(e, "q", "KeyQ") &&
        platform === "linux"
      ) {
        e.preventDefault();
        invoke("quit_app").catch(() => {});
        return;
      }
      if (update.detailsOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          closeUpdate();
        }
        return;
      }
      const blockedByModal = hasBlockingOverlay || hasOpenNativeDialog();
      const editingText = isEditableNode(e.target) || isEditableNode(document.activeElement);
      if (
        viewingChat &&
        mod &&
        !e.shiftKey &&
        !e.altKey &&
        matchesShortcutCode(e, ["[", "【"], ["BracketLeft"]) &&
        inMainApp &&
        !blockedByModal &&
        !editingText
      ) {
        e.preventDefault();
        setFeedCollapsed(false);
        setChatChannel(undefined);
        return;
      }
      if (
        mod &&
        !e.altKey &&
        !e.shiftKey &&
        (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
        inMainApp &&
        canToggleReader &&
        !blockedByModal &&
        !editingText
      ) {
        e.preventDefault();
        foldSplitDirection(e.key === "ArrowLeft" ? "left" : "right");
        return;
      }
      if (
        mod &&
        !e.altKey &&
        matchesShortcutCode(e, ["\\", "|", "、", "｜"], ["Backslash"]) &&
        inMainApp &&
        !blockedByModal &&
        !editingText &&
        (e.shiftKey ? canToggleReader : splitWorkspace)
      ) {
        e.preventDefault();
        if (e.shiftKey) toggleReaderCollapse();
        else toggleFeedCollapse();
      } else if (
        mod &&
        !e.shiftKey &&
        !e.altKey &&
        matchesShortcutCode(e, ["[", "【"], ["BracketLeft"]) &&
        inMainApp &&
        !blockedByModal &&
        !editingText &&
        (isWideLayout ? splitWorkspace : narrowShowingReader)
      ) {
        const hasHistory =
          isWideLayout && currentTab === "MESSAGES"
            ? msgReaderHistory.length > 0
            : homeReaderHistory.length > 0;
        if (hasHistory) {
          e.preventDefault();
          goBackInReaderHistory();
        } else if (isWideLayout && discoverReading) {
          e.preventDefault();
          toggleReaderCollapse();
        } else if (!isWideLayout && narrowShowingReader) {
          e.preventDefault();
          setNarrowShowingReader(false);
        }
      } else if (
        mod &&
        !e.shiftKey &&
        !e.altKey &&
        matchesShortcutKey(e, "k", "KeyK") &&
        inMainApp &&
        (!blockedByModal || showGlobalSearch === true)
      ) {
        e.preventDefault();
        setShowGlobalSearch((v) => !v);
      } else if (
        mod &&
        !e.shiftKey &&
        !e.altKey &&
        matchesShortcutKey(e, "n", "KeyN") &&
        inMainApp &&
        !blockedByModal &&
        !editingText
      ) {
        e.preventDefault();
        if (isAuthorized)
          launchOrAppendComposer({
            action: "NEW_TOPIC",
            initialCategoryId: selectedCategoryId ?? undefined,
          });
        else
          requestGuestLogin(
            "登录后发布话题",
            "登录 LINUX DO 账号，与佬友分享你的发现与见解", { kind: "new" }
          );
      } else if (
        mod &&
        !e.shiftKey &&
        !e.altKey &&
        matchesShortcutKey(e, "r", "KeyR") &&
        inMainApp &&
        !blockedByModal
      ) {
        e.preventDefault();
        if (viewingChat) {
          if (!readerCollapsedRef.current) chatRefreshRef.current?.click();
          if (chatList?.failed && !chatList.paused && !chatList.deferred) chatList.retry();
          return;
        }
        if (currentTab === "DISCOVER") requestDiscoverManualRefresh();
        else if (currentTab === "MESSAGES") requestMessagesManualRefresh();
        else loadFeed();
        if ((readingForum || (!isWideLayout && narrowShowingReader)) && activeSummary) {
          openTopic(activeSummary, { floor: targetFloor, forceRefresh: true });
        } else if (currentTab === "MESSAGES" && msgSummary) {
          openMessageTopic(msgSummary, { floor: msgTargetFloor, forceRefresh: true });
        }
      } else if (e.key === "Escape" && !e.defaultPrevented) {
        if (lightboxState) setLightboxState(null);
        else if (betaModalInfo) setBetaModalInfo(null);
        else if (inspectedBadge) setInspectedBadge(null);
        else if (showSiteBadgesModal) setShowSiteBadgesModal(false);
        else if (inspectedUsername) setInspectedUsername(null);
        else if (showGlobalSearch) setShowGlobalSearch(false);
        else if (guestPrompt) { guestTarget.current = undefined; setGuestPrompt(null); }
        else if (showLogoutConfirm) setShowLogoutConfirm(false);
        else if (showCloseAllTabsConfirm) setShowCloseAllTabsConfirm(false);
        else if (showQrLoginModal) {
          guestTarget.current = undefined;
          setShowQrLoginModal(false);
          setQrLoginInitialMode(undefined);
        } else if (showAuthModal) {
          guestTarget.current = undefined;
          setAuthModalStartAdding(false);
          setShowAuthModal(false);
        } // 增强阅读自行按层处理 Esc，避免越过查找或书签浮层。
      }
    };
    const tryHandleMouseSideBack = (target: EventTarget | null): boolean => {
      if (preferences.mouseSideButtonToggleFeed !== true) return false;
      if (!inMainApp || !splitWorkspace || !canToggleFeed || update.detailsOpen) return false;
      if (hasBlockingOverlay || hasOpenNativeDialog() || hasVisibleAriaModal()) return false;
      if (isEditableNode(target) || isEditableNode(document.activeElement)) return false;
      const now = Date.now();
      if (now - lastMouseSideToggleAtRef.current < 120) return true;
      lastMouseSideToggleAtRef.current = now;
      toggleFeedCollapse();
      return true;
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 3 || preferences.mouseSideButtonToggleFeed !== true) return;
      if (tryHandleMouseSideBack(e.target)) {
        e.preventDefault();
      }
    };
    const onAuxClick = (e: MouseEvent) => {
      if (e.button !== 3 || preferences.mouseSideButtonToggleFeed !== true) return;
      if (!inMainApp || !splitWorkspace) return;
      e.preventDefault();
    };
    const onNativeMouseSideBack = (e: Event) => {
      if (tryHandleMouseSideBack(document.activeElement)) {
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("auxclick", onAuxClick);
    window.addEventListener("lindo:mouse-side-back", onNativeMouseSideBack);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("auxclick", onAuxClick);
      window.removeEventListener("lindo:mouse-side-back", onNativeMouseSideBack);
    };
  }, [
    inMainApp,
    isWideLayout,
    readingForum,
    splitWorkspace,
    viewingChat,
    chatList,
    canToggleFeed,
    canToggleReader,
    preferences.mouseSideButtonToggleFeed,
    narrowShowingReader,
    isAuthorized,
    selectedCategoryId,
    loadFeed,
    currentTab,
    activeSummary,
    openTopic,
    targetFloor,
    msgSummary,
    openMessageTopic,
    msgTargetFloor,
    homeReaderHistory.length,
    msgReaderHistory.length,
    goBackInReaderHistory,
    lightboxState,
    enhancedTopic,
    showSiteBadgesModal,
    inspectedBadge,
    inspectedUsername,
    update.detailsOpen,
    closeUpdate,
    showGlobalSearch,
    guestPrompt,
    showLogoutConfirm,
    showCloseAllTabsConfirm,
    showQrLoginModal,
    showAuthModal,
    toggleFeedCollapse,
    toggleReaderCollapse,
    foldSplitDirection,
    composerReq,
    betaModalInfo,
    community,
    feature,
    platform,
    requestGuestLogin,
  ]);

  const handlePrimaryWebLogin = useCallback(async () => {
    if (browserAuthWatchdogRef.current) {
      clearTimeout(browserAuthWatchdogRef.current);
      browserAuthWatchdogRef.current = null;
    }
    setGuestPrompt(null);
    setAuthModalStartAdding(false);
    setShowAuthModal(false);
    setAuthStatusHint(null);
    try {
      const ok = await siteVerify(true, isDark);
      if (ok) {
        await syncFromRustState();
      } else {
        guestTarget.current = undefined;
        setAuthStatusHint("登录尚未完成，请重试。");
      }
    } catch (error) {
      guestTarget.current = undefined;
      setAuthStatusHint(typeof error === "string" ? error : "暂时无法打开登录，请重试或使用浏览器授权。");
    }
  }, [isDark, syncFromRustState]);

  const handleAddAccountWebLogin = useCallback(async () => {
    setGuestPrompt(null);
    setAuthModalStartAdding(false);
    setShowAuthModal(false);
    setAuthStatusHint(null);
    try {
      const ok = await addAccountWebLoginInRust(isDark);
      if (ok) {
        setActiveSummary(null);
        setActiveDetail(null);
        setMsgSummary(null);
        setMsgDetail(null);
        await syncFromRustState();
      }
    } catch (error) {
      setGlobalNotice(typeof error === "string" ? error : "添加账号未完成，请重试");
    }
  }, [isDark, syncFromRustState]);

  const handleBrowserOneClickAuth = useCallback(async () => {
    setGuestPrompt(null);
    if (inMainApp) {
      setAuthModalStartAdding(true);
      setShowAuthModal(true);
    }
    if (browserAuthWatchdogRef.current) {
      clearTimeout(browserAuthWatchdogRef.current);
      browserAuthWatchdogRef.current = null;
    }
    try {
      await startBrowserOneClickAuth();
      setAuthStatusHint("已在系统浏览器打开授权页，点击「授权」后返回即可");
      setGlobalNotice("已在系统浏览器打开授权页");
      browserAuthWatchdogRef.current = setTimeout(() => {
        browserAuthWatchdogRef.current = null;
        diagLog(
          "WARN",
          "AUTH",
          "BrowserAuth",
          "超过 45 秒未收到浏览器授权返回（浏览器可能未放行打开应用弹窗）",
          "请在浏览器弹窗点击「打开 Lindo」，或改用「使用 Linuxdo 登录」"
        );
        setAuthStatusHint("未收到浏览器返回，请重试或换一种方式登录");
      }, 45000);
    } catch (err) {
      const message = typeof err === "string" ? err : err instanceof Error ? err.message : "";
      setAuthStatusHint(message || "无法打开系统浏览器授权");
      setAuthModalStartAdding(true);
      setShowAuthModal(true);
    }
  }, [inMainApp]);

  const handleSwitchSavedAccount = useCallback(
    async (uname: string) => {
      setSwitchingBusy(true);
      try {
        const ok = await switchSavedAccount(uname);
        if (ok) {
          await syncFromRustState();
          setGlobalNotice(`已切换至 @${uname}`);
        } else if (isAuthorized) {
          setAuthStatusHint(`@${uname} 登录已过期，请重新登录`);
          setAuthModalStartAdding(true);
          setShowAuthModal(true);
        } else {
          const prompt = buildExpiredSessionGuestPrompt(uname);
          requestGuestLogin(prompt.title, prompt.subtitle);
        }
      } finally {
        setSwitchingBusy(false);
      }
    },
    [isAuthorized, requestGuestLogin, syncFromRustState]
  );

  const handleTriggerVerify = useCallback(
    async (opts?: InteractiveVerifyOptions) => {
      if (connectionRecovering || manualVerifyInFlight.current) return;
      manualVerifyInFlight.current = true;
      const forceRefresh = Boolean(opts?.forceRefresh);
      dispatchVerification({ type: "manual", busy: true });
      try {
        const ok = await triggerInteractiveVerifyOnce({ manual: true, forceRefresh, source: opts?.source });
        if (ok) {
          dispatchVerification({ type: "verified" });
          setCfAttentionDismissed(false);
          recoveryStarted.current = currentRecoveryEpoch();
          recoveryRead.current = recoverVerifiedView.current();
          setLastVerifiedAtMs((prev) => Math.max(Date.now(), (prev ?? 0) + 1));
          resumeTimingsAfterVerify();
          setGlobalNotice("站点验证已完成");
          await recoveryRead.current;
        }
      } catch {
        setGlobalNotice("连接未完成，请重试");
      } finally {
        manualVerifyInFlight.current = false;
        dispatchVerification({ type: "manual", busy: false });
      }
    },
    [connectionRecovering]
  );

  // Entry A: Reactive verify (SideRail shield, banners, error cards) -> NEVER force-purges healthy ticket
  const handleReactiveVerify = useCallback(() => {
    void handleTriggerVerify({ forceRefresh: false, source: "page" });
  }, [handleTriggerVerify]);
  handleReactiveVerifyRef.current = handleReactiveVerify;

  const handleLoadMoreTopics = useCallback(async () => {
    if (loadingMoreTopics || !hasMoreTopics || feedLoading) return;
    verificationBlocked.current.more = "idle";
    setLoadingMoreTopics(true);
    setLoadMoreError(null);
    setLoadMoreErrorIsChallenge429(false);
    setLoadMoreRetryAt(0);
    const generation = feedGenerationRef.current;
    const nextPage = feedPage + 1;
    const activeCustomRange = currentSort === "top" ? customTopAppliedRange : null;
    try {
      const matchedCatSlug =
        selectedCategoryId != null
          ? categoriesRef.current.find((c) => c.id === selectedCategoryId)?.slug ?? null
          : null;
      const res = activeCustomRange
        ? await fetchCustomRangeTopTopics({
            after: activeCustomRange.after,
            before: activeCustomRange.before,
            order: activeCustomRange.order,
            categoryId: selectedCategoryId,
            categorySlug: matchedCatSlug,
            tag: selectedTag,
            page: nextPage + 1,
          })
        : await fetchTopicFeed({
            sort: currentSort,
            page: nextPage,
            categoryId: selectedCategoryId,
            tag: selectedTag,
            topPeriod,
            order: currentSort === "latest" ? latestFeedOrder : undefined,
            username: currentUser?.username,
          });
      if (generation !== feedGenerationRef.current) return;
      const moreMax = computeMaxTopicId(res.topics);
      if (moreMax > baselineMaxTopicIdRef.current) {
        baselineMaxTopicIdRef.current = moreMax;
        setBaselineMaxTopicId(moreMax);
      }
      setTopics((prev) => {
        const existing = new Set(prev.map((t) => t.id));
        const unique = res.topics.filter((t) => !existing.has(t.id));
        return [...prev, ...unique];
      });
      setFeedPage(nextPage);
      setHasMoreTopics(res.hasMore);
    } catch (err: any) {
      if (generation !== feedGenerationRef.current) return;
      verificationBlocked.current.more = err instanceof SiteError && err.retryReadAfterVerification ? "blocked" : "idle";
      setLoadMoreRetryAt(serverRetryDeadline(err));
      setLoadMoreErrorIsChallenge429(err instanceof SiteError && err.isChallenge429);
      setLoadMoreError(err?.message || "加载更多失败");
    } finally {
      if (generation === feedGenerationRef.current) setLoadingMoreTopics(false);
    }
  }, [
    loadingMoreTopics,
    hasMoreTopics,
    feedLoading,
    feedPage,
    currentSort,
    latestFeedOrder,
    customTopAppliedRange,
    selectedCategoryId,
    selectedTag,
    topPeriod,
    currentUser?.username,
  ]);

  const retryVerifiedHomeFeed = useCallback(async () => {
    if (!homeFeedVisible || feedLoading) return;
    const blocked = verificationBlocked.current;
    // Each read consumes its ready state before sending the request. Another challenge needs a new confirmation.
    if (blocked.feed === "ready") {
      await loadFeed({ silent: topics.length > 0, reason: "verification" });
    } else if (blocked.more === "ready") {
      await handleLoadMoreTopics();
    }
  }, [homeFeedVisible, feedLoading, loadFeed, topics.length, handleLoadMoreTopics]);

  useEffect(() => { void retryVerifiedHomeFeed(); }, [retryVerifiedHomeFeed]);

  const updatePreferences = useCallback(
    (next: UserPreferences) => {
      if (!preferences.autoOpenFirstTopic && next.autoOpenFirstTopic) homeReaderClosed.current = false;
      const themeChanged =
        next.appearance !== preferences.appearance ||
        next.themeOption !== preferences.themeOption ||
        normalizeThemeStyle(next.themeStyle) !== normalizeThemeStyle(preferences.themeStyle) ||
        normalizeColorSchemePreset(next.colorSchemePreset) !==
          normalizeColorSchemePreset(preferences.colorSchemePreset);
      if (themeChanged) {
        const nextStyle = normalizeThemeStyle(next.themeStyle);
        const nextPreset = normalizeColorSchemePreset(next.colorSchemePreset);
        const allowThemeAnim = nextStyle !== "lightweight";
        performSmoothThemeSwitch(() => {
          const nextDark =
            next.appearance === "light"
              ? false
              : next.appearance === "dark"
                ? true
                : systemPrefersDark;
          applyPaletteToDocument(nextDark, next.themeOption, next.fontScale, nextStyle, nextPreset);
          document.documentElement.classList.toggle(
            "lindo-hide-mascot",
            nextStyle === "lightweight"
          );
          document.documentElement.classList.toggle(
            "lindo-reduce-motion",
            !(next.enableAnimations && nextStyle !== "lightweight")
          );
          setPreferences(next);
        }, allowThemeAnim);
      } else {
        setPreferences(next);
      }
      savePreferencesToRust(next).catch(() => {});
    },
    [preferences, systemPrefersDark]
  );

  const handleSwitchNetworkMode = useCallback(
    async (echRoutingMode: EchRoutingModePref) => {
      updatePreferences({ ...preferencesRef.current, echRoutingMode });
      markManualRetryIntent();
    },
    [updatePreferences]
  );

  const handleSelectAppIcon = useCallback(
    async (nextIconKey: string) => {
      const normalized = normalizeDesktopAppIcon(nextIconKey);
      const nextPrefs: UserPreferences = {
        ...preferencesRef.current,
        appIcon: normalized,
      };
      preferencesRef.current = nextPrefs;
      setPreferences(nextPrefs);
      setAppIconStatus({});
      try {
        lastSyncedNativeIconRef.current = `${normalized}|${systemPrefersDark}|${platform}`;
        await applyDesktopIconAsset(normalized, systemPrefersDark, platform);
        setAppIconStatus({ appliedKey: normalized, error: null });
      } catch (err) {
        setAppIconStatus({
          appliedKey: null,
          error: extractTauriErrorMessage(err, "切换图标失败，请重试"),
        });
      }
    },
    [applyDesktopIconAsset, platform, systemPrefersDark]
  );

  const toggleDarkPref = useCallback(() => {
    updatePreferences({
      ...preferences,
      appearance: isDark ? "light" : "dark",
    });
  }, [preferences, isDark, updatePreferences]);

  const handleUpdateReaderTypography = useCallback(
    (patch: {
      readerFontFamily?: ReaderFontFamily;
      readerFontStep?: number;
      readerWidthMode?: ReaderWidthMode;
      readerPaperMode?: ReaderPaperMode;
    }) => {
      updatePreferences({
        ...preferencesRef.current,
        ...patch,
      });
    },
    [updatePreferences]
  );

  const handleDeleteStandaloneDraft = useCallback(
    async (draft: ProfileDraftPreviewItem) => {
      if (draft.localKey) {
        await deleteLocalDraftInRust(draft.localKey).catch(() => {});
      }
      if (isAuthorized && draft.cloudDraftKey) {
        await deleteCloudDraft(draft.cloudDraftKey, draft.cloudSequence ?? 0).catch(() => {});
      }
      markDraftDeleted(draft.canonicalKey, draft.cloudDraftKey);
      setProfilePreviewDraft((prev) =>
        prev?.canonicalKey === draft.canonicalKey ? null : prev
      );
      await syncFromRustState();
    },
    [isAuthorized, syncFromRustState]
  );

  const handleStartInstallUpdate = useCallback(async () => {
    if (!updateInfo || installingUpdate || installingBetaUpdate) return;
    setInstallingUpdate(true);
    setUpdateError(null);
    setUpdateProgress({
      stage: "downloading",
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 1,
      message: "正在下载更新...",
    });
    try {
      const result = await downloadAndInstallUpdateInRust(updateInfo);
      update.close();
      setGlobalNotice(result === "opened_dmg" ? "安装包已打开，拖入「应用程序」即可更新" : "更新包已就绪");
    } catch (err: unknown) {
      const errMsg = extractTauriErrorMessage(err, "更新失败，请重试");
      diagLog("WARN", "SYSTEM", "DesktopUpdate", "下载或安装更新失败", errMsg);
      setUpdateError(errMsg);
    } finally {
      setInstallingUpdate(false);
    }
  }, [updateInfo, installingUpdate, installingBetaUpdate, update.close]);

  const startBetaInstall = useCallback(
    async (info: DesktopUpdateInfo) => {
      if (installingUpdate || installingBetaUpdate) return;
      setBetaModalInfo(info);
      setInstallingBetaUpdate(true);
      setBetaUpdateError(null);
      setUpdateProgress({
        stage: "downloading",
        downloadedBytes: 0,
        totalBytes: 0,
        percent: 1,
        message: "正在下载 Beta 测试版...",
      });
      try {
        const result = await downloadAndInstallUpdateInRust(info, "beta");
        setBetaModalInfo(null);
        setGlobalNotice(
          result === "opened_dmg"
            ? "Beta 安装包已打开，拖入「应用程序」即可更新"
            : "Beta 更新包已就绪"
        );
      } catch (err: unknown) {
        const errMsg = extractTauriErrorMessage(err, "Beta 更新失败，请重试");
        diagLog("WARN", "SYSTEM", "GitHubBetaUpdate", "下载或安装 Beta 更新失败", errMsg);
        setBetaUpdateError(errMsg);
      } finally {
        setInstallingBetaUpdate(false);
      }
    },
    [installingUpdate, installingBetaUpdate]
  );

  useEffect(() => {
    if (!feature) return;
    const dismiss=(e:KeyboardEvent)=>{
      if(e.key === "Escape" && !document.querySelector("dialog[open]")) {
        e.preventDefault(); e.stopImmediatePropagation(); setFeature(undefined);
      } else if(e.key==="Escape" && document.querySelector("dialog[open]")) e.stopImmediatePropagation();
    };
    window.addEventListener("keydown",dismiss,true);
    return ()=>window.removeEventListener("keydown",dismiss,true);
  },[feature]);

  const handleConfirmBetaUpdate = useCallback(async () => {
    if (checkingBetaUpdate || installingBetaUpdate || installingUpdate) return;
    setCheckingBetaUpdate(true);
    setBetaUpdateError(null);
    try {
      const betaInfo = await checkBetaAppUpdateInRust();
      if (!betaInfo.hasUpdate) {
        const alreadyOnLatestBeta =
          betaInfo.currentVersion.includes("-") &&
          betaInfo.latestVersion === betaInfo.currentVersion;
        setGlobalNotice(
          alreadyOnLatestBeta ? "当前已是最新 Beta 测试版" : "当前暂无可用的新版 Beta 测试版"
        );
        return;
      }
      setCheckingBetaUpdate(false);
      setUpdateProgress(null);
      setBetaModalInfo(betaInfo);
    } catch (err: unknown) {
      const errMsg = extractTauriErrorMessage(err, "检查 Beta 版本失败，请稍后重试");
      diagLog("WARN", "SYSTEM", "GitHubBetaUpdate", "检查 Beta 版本失败", errMsg);
      setGlobalNotice(errMsg);
    } finally {
      setCheckingBetaUpdate(false);
    }
  }, [checkingBetaUpdate, installingBetaUpdate, installingUpdate]);

  // 120fps DOM-direct resizable split divider drag (ZERO React re-renders during mousemove!)
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const leftPaneRef = useRef<HTMLDivElement | null>(null);
  const startSplitDrag = (e: React.MouseEvent) => {
    if (e.button !== 0 || feedCollapsed || readerCollapsed) return;
    e.preventDefault();
    const container = splitContainerRef.current;
    const leftEl = leftPaneRef.current;
    if (!container || !leftEl) return;
    const startX = e.clientX;
    const rect = container.getBoundingClientRect();
    let latestFraction = sanitizeSplitFraction(preferences.splitFraction);
    let engaged = false;
    let rafId = 0;

    const onMove = (ev: MouseEvent) => {
      if ((ev.buttons & 1) === 0) {
        onUp();
        return;
      }
      if (!engaged) {
        if (Math.abs(ev.clientX - startX) < 3) return;
        engaged = true;
        setIsDraggingSplit(true);
      }
      const raw = (ev.clientX - rect.left) / Math.max(1, rect.width);
      latestFraction = Math.max(0.28, Math.min(0.62, raw));
      if (rafId === 0) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          if (leftPaneRef.current) {
            leftPaneRef.current.style.width = `${Math.round(latestFraction * 1000) / 10}%`;
          }
        });
      }
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (rafId !== 0) cancelAnimationFrame(rafId);
      if (engaged) {
        setIsDraggingSplit(false);
        updatePreferences({ ...preferences, splitFraction: latestFraction });
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  if (!bootstrapped) {
    return <div className="h-screen w-screen" style={{ backgroundColor: "var(--canvas)" }} />;
  }

  const closeOpenTopic = (id: number, activeId?: number) => {
    const index = openTopics.findIndex(t => t.id === id);
    const multi = Boolean(preferences.keepOpenTopics);
    if (multi ? index < 0 : activeId !== id) return;
    const neighbour = multi ? openTopics[index + 1] ?? openTopics[index - 1] : undefined;
    const close = () => {
      if (lastOpenTopic.current?.id === id) lastOpenTopic.current = null;
      openFloors.current.delete(id);
      tabViews.delete(id);
      setOpenTopics(previous => previous.filter(t => t.id !== id));
      if (multi) {
        setHomeReaderHistory(history => history.filter(entry => entry.summary.id !== id));
        setMsgReaderHistory(history => history.filter(entry => entry.summary.id !== id));
      } else if (viewingMessage) setMsgReaderHistory([]);
      else setHomeReaderHistory([]);

      // Both wide panes remember their own selection. Clear even a hidden pane
      // pointing at this tab, so returning to it cannot resurrect the closed topic.
      if ((multi || !viewingMessage) && activeSummaryRef.current?.id === id) {
        homeReaderClosed.current = true;
        ++topicReqSeqRef.current;
        setActiveSummary(null);
        setActiveDetail(null);
        setReaderLoading(false);
        setReaderFilterLoading(false);
        setReaderError(null);
        verificationBlocked.current.reader = false;
      }
      if ((multi || viewingMessage) && msgSummaryRef.current?.id === id) {
        ++msgReqSeqRef.current;
        setMsgSummary(null);
        setMsgDetail(null);
        setMsgReaderLoading(false);
        setMsgFilterLoading(false);
        setMsgReaderError(null);
        verificationBlocked.current.message = false;
      }
      setComposerReq(req => req?.topicId === id ? null : req);
      if (activeId !== id) return;
      if (neighbour) {
        if (currentTab === "MESSAGES" && isWideLayout) void openMessageTopic(neighbour, { bypassGuard: true, resumeTab: true });
        else void openTopic(neighbour, { bypassGuard: true, resumeTab: true });
      } else {
        setNarrowShowingReader(false);
        setFeedCollapsed(false);
        // No topic left on the right: collapse the empty reader pane (user can re-expand manually).
        if (splitWorkspace) {
          if (!readerCollapsedRef.current) triggerPaneAnim("reader");
          if (currentTab === "MESSAGES") setMsgReaderCollapsed(true);
          else setHomeReaderCollapsed(true);
        }
      }
    };
    const editor = composerReqRef.current;
    if (editor?.topicId && (editor.topicId === id || activeId === id) && composerExitGuardRef.current) {
      composerExitGuardRef.current(close);
    } else close();
  };

  const performCloseAllOpenTopics = () => {
    const closeAllNow = () => {
      lastOpenTopic.current = null;
      openFloors.current.clear();
      tabViews.clear();
      liveScrollTopByTopicRef.current.clear();
      setOpenTopics([]);
      setHomeReaderHistory([]);
      setMsgReaderHistory([]);
      homeReaderClosed.current = true;
      ++topicReqSeqRef.current;
      setActiveSummary(null);
      setActiveDetail(null);
      setReaderLoading(false);
      setReaderFilterLoading(false);
      setReaderError(null);
      verificationBlocked.current.reader = false;
      ++msgReqSeqRef.current;
      setMsgSummary(null);
      setMsgDetail(null);
      setMsgReaderLoading(false);
      setMsgFilterLoading(false);
      setMsgReaderError(null);
      verificationBlocked.current.message = false;
      setComposerReq((req) => (req?.topicId ? null : req));
      setNarrowShowingReader(false);
      setFeedCollapsed(false);
      if (splitWorkspace) {
        if (!readerCollapsedRef.current) triggerPaneAnim("reader");
        if (currentTab === "MESSAGES") setMsgReaderCollapsed(true);
        else setHomeReaderCollapsed(true);
      }
    };
    const editor = composerReqRef.current;
    if (editor?.topicId && composerExitGuardRef.current) {
      composerExitGuardRef.current(closeAllNow);
    } else {
      closeAllNow();
    }
  };

  const requestCloseAllOpenTopics = () => {
    if (openTopics.length === 0) return;
    const openIds = new Set(openTopics.map((t) => t.id));
    const hasUnsentDraft = Object.values(drafts).some(
      (d) => d.topicId != null && openIds.has(d.topicId) && Boolean(d.raw?.trim() || d.title?.trim())
    );
    if (hasUnsentDraft) {
      setShowCloseAllTabsConfirm(true);
    } else {
      performCloseAllOpenTopics();
    }
  };

  const hasOpenTopicBar = Boolean(preferences.keepOpenTopics && openTopics.length > 0);
  // 增强阅读弹窗打开时屏蔽 OpenTopicBar，防止弹窗与标签栏同时响应点击。
  const renderOpenTopics = (activeId?: number, topEdge = false) => preferences.keepOpenTopics && (
    <OpenTopicBar topics={openTopics} activeId={activeId} topEdge={topEdge}
      blocked={Boolean(community || feature || enhancedTopic || (isWideLayout && readerCollapsed) || composerReq || showGlobalSearch ||
        lightboxState || showAuthModal || showQrLoginModal || showLogoutConfirm || showCloseAllTabsConfirm || showSiteBadgesModal ||
        inspectedUsername || inspectedBadge || guestPrompt || betaModalInfo || update.detailsOpen)}
      onSelect={(topic) => {
        if (currentTab === "MESSAGES" && isWideLayout) {
          setMsgReaderHistory([]);
          void openMessageTopic(topic, { resumeTab: true });
        } else {
          setHomeReaderHistory([]);
          if (profileWorkbenchActive) {
            setProfilePreviewDraft(null);
          }
          void openTopic(topic, { resumeTab: true, fromTabBar: true });
        }
      }}
      onRemove={(id) => closeOpenTopic(id, activeId)}
      onRemoveAll={requestCloseAllOpenTopics} />
  );
  const activeRightSummary = currentTab === "MESSAGES" ? msgSummary : activeSummary;
  const activeRightDetail = currentTab === "MESSAGES" ? msgDetail : activeDetail;
  const activeRightLoading = currentTab === "MESSAGES" ? msgReaderLoading : readerLoading;
  const activeRightError = currentTab === "MESSAGES" ? msgReaderError : readerError;
  const activeRightFloor = currentTab === "MESSAGES" ? msgTargetFloor : targetFloor;
  const activeRightFloorHighlight =
    currentTab === "MESSAGES" ? msgTargetFloorHighlight : targetFloorHighlight;
  const activeRightFocusFooter =
    currentTab === "MESSAGES" ? msgTargetFloorFocusFooter : targetFloorFocusFooter;
  const activeRightNonce = currentTab === "MESSAGES" ? uiSignals.msgJumpSeq : uiSignals.targetJumpSeq;
  const activeRightInlineReply = currentTab === "MESSAGES" ? msgTargetInlineReply : targetInlineReply;
  const activeRightOnlyOp = currentTab === "MESSAGES" ? msgOnlyOp : onlyOpFilter;

  const openCommunityWeb = (url: string) => {
    recordApp(communityOwner, url);
    openInAppForumPanel(url, isDark, url !== "https://linux.do/apps" && isCompactForumPanelUrl(url) ? { compact: true } : undefined)
      .catch(() => openUrl(url));
  };
  const chatTab = viewingChat ? {
    list: <ChatPane part="list" />,
    loading: chatList.loading,
    failed: chatList.failed,
    onRefresh: () => {
      chatList.refresh();
      chatRefreshRef.current?.click();
    },
    onWeb: () => openCommunityWeb(chatChannel ? `https://linux.do/chat/c/-/${chatChannel}` : "https://linux.do/chat"),
    onLeave: () => setChatOpen(false),
  } : undefined;

  const renderComposerInstance = (): React.ReactNode => {
    if (!composerReq) return null;
    const draftKey = composerReq.draftKeyOverride ?? (composerReq.action === "NEW_TOPIC"
      ? "new_topic" : `edit_${composerReq.postId}`);
    const matchingTopicDetail =
      composerReq.topicId && activeDetailRef.current?.id === composerReq.topicId
        ? activeDetailRef.current
        : composerReq.topicId && msgDetailRef.current?.id === composerReq.topicId
          ? msgDetailRef.current
          : null;
    const matchingTopicSummary =
      composerReq.topicId && activeSummary?.id === composerReq.topicId
        ? activeSummary
        : composerReq.topicId && msgSummary?.id === composerReq.topicId
          ? msgSummary
          : null;
    const enrichedComposerReq: ComposerLaunchRequest =
      composerReq.action === "REPLY"
        ? {
            replyCost: Math.max(0, matchingTopicDetail?.replyCost ?? 0),
            isLotteryTopic: isLotteryTopicTags(
              matchingTopicDetail?.tags?.length
                ? matchingTopicDetail.tags
                : matchingTopicSummary?.tags
            ),
            hasParticipated: hasViewerParticipatedInTopic(matchingTopicDetail, currentUser),
            ...composerReq,
          }
        : composerReq;
    return (
      <ComposerModal
        key={`${currentUser?.userId ?? 0}_${composerReq.action}_${composerReq.topicId || 0}_${composerReq.postId || 0}_${draftKey}`}
        request={enrichedComposerReq}
        currentUser={currentUser}
        categories={categories}
        presentation="modal"
        appendQuote={composerAppendQuote}
        exitGuardRef={composerExitGuardRef}
        localDraftKey={draftKey}
        lastVerifiedAtMs={lastVerifiedAtMs}
        savedDraft={drafts[draftKey]}
        onTopicEdited={(topicId, changes) => {
          const category = categories.find((c) => c.id === changes.categoryId);
          const patch = category ? { ...changes, categoryName: category.displayName, categoryColorHex: category.colorHex } : changes;
          const apply = <T extends TopicSummary | TopicDetailModel>(topic: T | null) =>
            topic?.id === topicId ? { ...topic, ...patch } : topic;
          setActiveSummary(apply);
          setMsgSummary(apply);
          setActiveDetail(apply);
          setMsgDetail(apply);
          setTopics((current) => current.map((topic) => topic.id === topicId ? { ...topic, ...patch } : topic));
        }}
        onClose={() => {
          setComposerReq(null);
          setComposerAppendQuote(null);
          syncFromRustState();
        }}
        onPublished={({ topicId, post, pendingReview }) => {
          const act = composerReq.action;
          setComposerReq(null);
          setComposerAppendQuote(null);
          if (act === "NEW_TOPIC") {
            setProfilePreviewDraft(null);
          }
          syncFromRustState();
          if (pendingReview) {
            setPendingReviewNotice({
              action: act === "REPLY" ? "REPLY" : "NEW_TOPIC",
            });
            return;
          }
          if (act === "NEW_TOPIC" && topicId) {
            loadFeed();
            openTopicById(topicId, "新发布话题", 1, true);
            return;
          }
          const isMsgReader = Boolean(
            isWideLayout && currentTab === "MESSAGES" && msgDetailRef.current?.id === topicId
          );
          const isHomeReader = Boolean(!isMsgReader && activeDetailRef.current?.id === topicId);

          if (act === "REPLY" && topicId) {
            const targetDet = isMsgReader ? msgDetailRef.current : activeDetailRef.current;
            const targetSum = isMsgReader ? msgSummary : activeSummary;
            const publishedReplyCost = Math.max(
              0,
              targetDet?.replyCost ?? enrichedComposerReq.replyCost ?? 0
            );
            const publishedIsLottery = Boolean(
              enrichedComposerReq.isLotteryTopic ||
                isLotteryTopicTags(targetDet?.tags) ||
                isLotteryTopicTags(targetSum?.tags)
            );
            if (publishedReplyCost > 0 || publishedIsLottery) {
              setGlobalNotice(
                publishedReplyCost > 0
                  ? `已回复参与（消耗 ${publishedReplyCost} 社区点数）`
                  : "已回复参与抽奖"
              );
            }
            const cachedDet = getCachedTopicDetail(topicId);
            if (cachedDet) {
              putCachedTopicDetail({ ...cachedDet, viewerParticipated: true });
            }
          }

          if (post && topicId && (isMsgReader || isHomeReader)) {
            if (act === "EDIT") {
              const editUpdate = (prev: TopicDetailModel | null) => {
                if (prev?.id !== topicId) return prev;
                const posts = new Map(prev.posts.map((p) => [p.id, p]));
                posts.set(post.id, mergePostPreservingBadges(posts.get(post.id), post));
                return {
                  ...prev,
                  posts: Array.from(posts.values()).sort((a, b) => a.postNumber - b.postNumber),
                };
              };
              if (isMsgReader) {
                setMsgTargetInlineReply(null);
                setMsgDetail(editUpdate);
                setMessageResumeTop(undefined);
                setMsgTargetFloorFocusFooter(false);
                setMsgTargetFloorHighlight(true);
                setMsgTargetFloor(post.postNumber);
                requestMsgJump();
              } else {
                setTargetInlineReply(null);
                setActiveDetail(editUpdate);
                setHomeResumeTop(undefined);
                setTargetFloorFocusFooter(false);
                setTargetFloorHighlight(true);
                setTargetFloor(post.postNumber);
                requestTargetJump();
              }
              return;
            }

            // REPLY: if ONLY_OP / SUMMARY filter is active, switch cleanly back to ALL targeting the new reply
            const wasFiltered = isMsgReader
              ? msgOnlyOp || msgSummaryFilter
              : onlyOpFilter || summaryFilter;
            if (wasFiltered) {
              const targetSummary = isMsgReader ? msgSummary : activeSummary;
              if (targetSummary) {
                if (isMsgReader) {
                  setMsgTargetInlineReply(null);
                  void openMessageTopic(targetSummary, {
                    floor: post.postNumber,
                    highlightFloor: true,
                    onlyOp: false,
                    summary: false,
                    forceRefresh: true,
                  });
                } else {
                  setTargetInlineReply(null);
                  void openTopic(targetSummary, {
                    floor: post.postNumber,
                    highlightFloor: true,
                    onlyOp: false,
                    summary: false,
                    forceRefresh: true,
                    trackVisit: false,
                  });
                }
                return;
              }
            }

            const curDetail = isMsgReader ? msgDetailRef.current : activeDetailRef.current;
            if (!curDetail) return;
            const plan = planPostReplyUpdate(curDetail, post, mergePostPreservingBadges);

            if (plan.mode === "inline") {
              const inlineTarget: InlineReplyJumpTarget = {
                topicId,
                parentPostId: plan.parentPostId,
                parentFloor: plan.parentFloor,
                replyPost: post,
                nonce: ++inlineReplyJumpSeqRef.current,
              };
              const applyInlinePlan = (prev: TopicDetailModel | null) => {
                if (prev?.id !== topicId) return prev;
                const latest = planPostReplyUpdate(prev, post, mergePostPreservingBadges);
                const next = latest.mode === "inline" ? latest.nextDetail : plan.nextDetail;
                return { ...next, viewerParticipated: true };
              };
              if (isMsgReader) {
                setMsgDetail(applyInlinePlan);
                setMessageResumeTop(undefined);
                setMsgTargetInlineReply(inlineTarget);
              } else {
                setActiveDetail(applyInlinePlan);
                setHomeResumeTop(undefined);
                setTargetInlineReply(inlineTarget);
              }
              return;
            }

            if (plan.mode === "tail_immediate") {
              const participatedDetail = { ...plan.nextDetail, viewerParticipated: true };
              if (isMsgReader) {
                setMsgTargetInlineReply(null);
                setMsgDetail(participatedDetail);
                setMessageResumeTop(undefined);
                setMsgTargetFloorFocusFooter(false);
                setMsgTargetFloorHighlight(true);
                setMsgTargetFloor(plan.targetFloor);
                requestMsgJump();
              } else {
                setTargetInlineReply(null);
                setActiveDetail(participatedDetail);
                setHomeResumeTop(undefined);
                setTargetFloorFocusFooter(false);
                setTargetFloorHighlight(true);
                setTargetFloor(plan.targetFloor);
                requestTargetJump();
              }
              return;
            }

            // plan.mode === "tail_fetch": long paginated topic reply to topic / #1 / unloaded #K ->
            // load the true tail window (last ~20 IDs ending with newPost) so no artificial middle gap forms!
            void fetchPostsByIds(topicId, plan.tailFetchIds, undefined, curDetail.lastReadPostNumber)
              .catch(() => [] as PostItemModel[])
              .then((fetchedTail) => {
                if (isMsgReader) {
                  if (msgDetailRef.current?.id !== topicId) return;
                  setMsgTargetInlineReply(null);
                  setMsgDetail((prev) =>
                    prev?.id === topicId
                      ? {
                          ...mergePublishedTailPosts(prev, fetchedTail, post, mergePostPreservingBadges),
                          viewerParticipated: true,
                        }
                      : prev
                  );
                  setMessageResumeTop(undefined);
                  setMsgTargetFloorFocusFooter(false);
                  setMsgTargetFloorHighlight(true);
                  setMsgTargetFloor(plan.targetFloor);
                  requestMsgJump();
                } else {
                  if (activeDetailRef.current?.id !== topicId) return;
                  setTargetInlineReply(null);
                  setActiveDetail((prev) =>
                    prev?.id === topicId
                      ? {
                          ...mergePublishedTailPosts(prev, fetchedTail, post, mergePostPreservingBadges),
                          viewerParticipated: true,
                        }
                      : prev
                  );
                  setHomeResumeTop(undefined);
                  setTargetFloorFocusFooter(false);
                  setTargetFloorHighlight(true);
                  setTargetFloor(plan.targetFloor);
                  requestTargetJump();
                }
              });
          } else if (act === "EDIT" && !post) {
            return;
          } else if (isWideLayout && currentTab === "MESSAGES" && msgSummary) {
            const fallbackFloor = resolveFallbackReplyTailFloor(msgDetailRef.current, msgSummary);
            setMsgTargetInlineReply(null);
            void openMessageTopic(msgSummary, {
              floor: fallbackFloor,
              highlightFloor: true,
              onlyOp: false,
              summary: false,
              forceRefresh: true,
            });
          } else if (activeSummary) {
            const fallbackFloor = resolveFallbackReplyTailFloor(activeDetailRef.current, activeSummary);
            setTargetInlineReply(null);
            void openTopic(activeSummary, {
              floor: fallbackFloor,
              highlightFloor: true,
              onlyOp: false,
              summary: false,
              forceRefresh: true,
              trackVisit: false,
            });
          }
        }}
        onTriggerVerify={(opts) => {
          void handleTriggerVerify({
            forceRefresh: opts?.forceRefresh ?? true,
            source: "page",
          });
        }}
      />
    );
  };

  const isMacos = platform === "macos";
  const activeRailWidthPx = sidebarCollapsed ? 0 : isMacos ? 76 : 72;
  const activeWorkspaceWidthPx = Math.max(320, windowWidth - activeRailWidthPx);
  // Only show the toggle buttons when enabled in 佬友定制.
  // On HOME feed, the sidebar toggle sits directly before the "动态" sort tab.
  // On other views (Discover / Messages / Profile / collapsed-feed Reader), keep a top-left toggle
  // anchored beside macOS close/minimize/zoom controls so the sidebar can always be restored.
  const showFloatingSidebarToggle = showSidebarToggleButton && !homeFeedVisible;
  const sidebarToggleLeftPx = isMacos ? 82 : sidebarCollapsed ? 10 : 80;
  const topbarLeftInsetPx = showFloatingSidebarToggle
    ? Math.max(0, sidebarToggleLeftPx + 28 + 10 - activeRailWidthPx)
    : isMacos && sidebarCollapsed
      ? 80
      : 0;
  const feedCenteredMarginPx =
    isWideLayout && readerCollapsed ? Math.max(0, (activeWorkspaceWidthPx - 820) / 2) : 0;
  const feedTopbarExtraLeftPx = Math.max(0, Math.round(topbarLeftInsetPx - 16 - feedCenteredMarginPx));
  const readerAtLeftEdge =
    (!isWideLayout && narrowShowingReader) ||
    ((splitWorkspace || viewingChat) && feedCollapsed);
  const hasTopOpenTopicBar =
    readerAtLeftEdge &&
    !viewingChat &&
    !(profileWorkbenchActive && Boolean(profilePreviewDraft)) &&
    hasOpenTopicBar;
  const readerCenteredMarginPx =
    readerAtLeftEdge && !hasTopOpenTopicBar
      ? Math.max(0, (activeWorkspaceWidthPx - 940) / 2)
      : 0;
  const readerTopbarExtraLeftPx =
    readerAtLeftEdge && !hasTopOpenTopicBar
      ? Math.max(0, Math.round(topbarLeftInsetPx - 12 - readerCenteredMarginPx))
      : 0;
  const openTopicsLeftInsetPx = hasTopOpenTopicBar ? topbarLeftInsetPx : 0;
  const rightPaneLeftInsetPx = readerAtLeftEdge ? topbarLeftInsetPx : 0;

  return (
    <UiVisualModeProvider value={uiVisualMode}>
    <DesktopAppIconProvider value={normalizeDesktopAppIcon(preferences.appIcon)}>
    <WindowsWindowControls enabled={platform === "windows"} />
    <div
      className="relative flex h-screen w-screen overflow-hidden"
      style={{ backgroundColor: "var(--canvas)", color: "var(--ink-primary)" }}
    >
      {!inMainApp ? (
        <WelcomeLoginScreen
          isDark={isDark}
          isMacos={platform === "macos"}
          statusMessage={authStatusHint}
          hasSavedAccounts={savedAccounts.length > 0}
          onPrimaryWebLogin={handlePrimaryWebLogin}
          onBrowserOneClickAuth={handleBrowserOneClickAuth}
          onOpenQrLogin={openQrLoginRedeem}
          onOpenSavedAccounts={openAccountManagement}
          onGuestBrowse={(saved) => {
            setIsGuestMode(true);
            if (!saved) setGlobalNotice("本次可浏览，未能记住选择");
            setAuthStatusHint(null);
          }}
          networkSettings={<NetworkRoutingSetting
            mode={preferences.echRoutingMode}
            onSelect={(echRoutingMode) => updatePreferences({ ...preferences, echRoutingMode })}
          />}
          onToggleDark={toggleDarkPref}
        />
      ) : (
        <>
          {/* 非首页视图（发现/消息/我的/全屏阅读）保留左上角边栏控制按钮，避免隐藏边栏后无法恢复 */}
          {showFloatingSidebarToggle && (
            <button
              type="button"
              data-testid="sidebar-toggle-btn"
              onClick={toggleSidebar}
              title={sidebarCollapsed ? "显示左侧导航栏" : "隐藏左侧导航栏"}
              aria-label={sidebarCollapsed ? "显示左侧导航栏" : "隐藏左侧导航栏"}
              aria-expanded={!sidebarCollapsed}
              aria-controls="lindo-side-rail"
              className="lindo-no-drag lindo-interactive lindo-sidebar-toggle-btn absolute z-40 flex h-7 w-7 items-center justify-center rounded-[7px] cursor-pointer select-none"
              style={{
                top: 11,
                left: sidebarToggleLeftPx,
                color: sidebarCollapsed ? "var(--ink-secondary)" : "var(--ink-primary)",
              }}
            >
              <LinDoIcons.Sidebar size={17} />
            </button>
          )}

          {/* 左侧导航栏 */}
          <SideRail
            collapsed={sidebarCollapsed}
            onOpenSearch={() => setShowGlobalSearch(true)}
            navOrder={preferences.navOrder}
            currentTab={currentTab}
            isDark={isDark}
            chatUnread={chatUnread}
            unreadCount={messageBadgeCount}
            hasUpdate={Boolean(updateInfo?.hasUpdate)}
            isMacos={platform === "macos"}
            cfAttentionNeeded={cfAttentionNeeded && !cfAttentionDismissed}
            connectionPending={connectionPending}
            verifyActive={verifyActive}
            pinnedTopics={pinnedTopics}
            knownTopics={currentSort === "follow" ? undefined : topics}
            categories={categories}
            getPinnedDrawerAnchorRect={getPinnedDrawerAnchorRect}
            onOpenPinnedTopic={(item) => {
              // 开启增强阅读后，从置顶抽屉打开话题也走弹窗（按未读进度定位）。
              if (preferencesRef.current.enhanceReading === true) {
                openEnhancedTopic(item.topicId, item.title, 0);
                return;
              }
              setHomeReaderHistory([]);
              openTopicById(item.topicId, item.title, undefined, false);
            }}
            onUnpinTopic={unpinTopic}
            onMovePinnedTopic={movePinnedTopic}
            onTriggerVerify={() => {
              void handleTriggerVerify({ source: "sidebar" });
            }}
            onJumpToLatestMessage={() => requestMessageJump()}
            onSelectTab={(tab) => {
              if (tab === currentTab) {
                if (narrowChat && chatChannel) {
                  setChatChannel(undefined);
                  requestMessagesTabTap();
                  return;
                }
                if (!isWideLayout && narrowShowingReader) {
                  setNarrowShowingReader(false);
                  lastHomeTabClickAtRef.current = 0;
                  if (tab === "MESSAGES") requestMessagesTabTap();
                  return;
                }
                if (feedCollapsed) {
                  triggerPaneAnim("feed");
                  setFeedCollapsed(false);
                }
                if (tab === "PROFILE") {
                  if (profileWorkbench !== null) {
                    setProfileWorkbench(null);
                    setProfilePreviewDraft(null);
                    setNarrowShowingReader(false);
                  } else {
                    requestProfileReset();
                  }
                  return;
                }
                if (tab === "MESSAGES") {
                  requestMessagesTabTap();
                }
                if (tab === "HOME") {
                  const now = Date.now();
                  const isDoubleClick =
                    lastHomeTabClickAtRef.current > 0 &&
                    now - lastHomeTabClickAtRef.current <= 450 &&
                    now - lastHomeDoubleRefreshAtRef.current >= 500;
                  requestHomeFeedScrollToTop();
                  if (isDoubleClick) {
                    lastHomeTabClickAtRef.current = 0;
                    lastHomeDoubleRefreshAtRef.current = now;
                    if (pendingNewCount > 0) {
                      applyPendingNewTopicsNow();
                    } else {
                      void loadFeed({ reason: "manual", bypassShortCache: true });
                    }
                  } else {
                    lastHomeTabClickAtRef.current = now;
                  }
                }
                return;
              }
              lastHomeTabClickAtRef.current = 0;
              if (tab === "DISCOVER") setFeedCollapsed(false);
              if (tab === "MESSAGES" && !msgSummary) setFeedCollapsed(false);
              if (tab === "HOME" && !activeSummary) setFeedCollapsed(false);
              // LD-177: Preserve active reader scrollTop & anchor floor unconditionally on tab switch
              // (regardless of `keepOpenTopics`), so leaving HOME for PROFILE/DISCOVER/MESSAGES and returning
              // restores both the Home feed list scrollTop and the active topic reading viewport with zero jump.
              if (visibleTopic) {
                const floor =
                  liveFloorByTopicRef.current.get(visibleTopic.id) ??
                  openFloors.current.get(visibleTopic.id);
                const savedTop =
                  liveScrollTopByTopicRef.current.get(visibleTopic.id) ??
                  tabViews.get(visibleTopic.id)?.scrollTop;
                if (currentTab === "MESSAGES" && isWideLayout) {
                  if (savedTop !== undefined) setMessageResumeTop(savedTop);
                  if (floor) {
                    setMsgTargetFloor(floor);
                    setMsgTargetFloorHighlight(false);
                  }
                } else {
                  if (savedTop !== undefined) setHomeResumeTop(savedTop);
                  if (floor) {
                    setTargetFloor(floor);
                    setTargetFloorHighlight(false);
                  }
                }
              }
              if (tab === "HOME" && activeSummary) {
                const homeSavedTop =
                  liveScrollTopByTopicRef.current.get(activeSummary.id) ??
                  tabViews.get(activeSummary.id)?.scrollTop;
                const homeFloor =
                  liveFloorByTopicRef.current.get(activeSummary.id) ??
                  openFloors.current.get(activeSummary.id);
                if (homeSavedTop !== undefined) setHomeResumeTop(homeSavedTop);
                if (homeFloor) {
                  setTargetFloor(homeFloor);
                  setTargetFloorHighlight(false);
                }
              }
              setCurrentTab(tab);
              setNarrowShowingReader(false);
              if (tab === "MESSAGES") {
                requestMessagesTabTap();
              }
            }}
            onPublishClick={() => {
              if (!isAuthorized) {
                requestGuestLogin(
                  "登录后发布话题",
                  "登录 LINUX DO 账号，与佬友分享你的发现与见解", { kind: "new" }
                );
              } else {
                launchOrAppendComposer({
                  action: "NEW_TOPIC",
                  initialCategoryId: selectedCategoryId ?? undefined,
                });
              }
            }}
            onToggleTheme={toggleDarkPref}
          />

          {/* 右侧主内容分栏容器 */}
          {/* 增强阅读弹窗打开时让聊天工作区进入 obscured 状态，暂停其动效与交互。 */}
          <ChatWorkspace
            key={communityOwner} username={communityOwner} active={viewingChat}
            channels={channels} updates={chatUpdates} chatList={chatList}
            channel={chatChannel} onSelect={channel => { setChatChannel(channel); setChatCollapsed(false); }}
            refreshRef={chatRefreshRef} narrow={narrowChat} listCollapsed={feedCollapsed} onToggleList={toggleFeedCollapse}
            obscured={readerCollapsed || Boolean(composerReq || showGlobalSearch || lightboxState || enhancedTopic || showAuthModal || showQrLoginModal || showLogoutConfirm || showCloseAllTabsConfirm || showSiteBadgesModal || inspectedUsername || inspectedBadge || guestPrompt || betaModalInfo || community || feature) || verifyActive}
            nudgeNonce={uiSignals.notifRefreshSeq}
            directoryTopNonce={uiSignals.messagesTabTapSeq}
            onInspectUser={inspectUserFromChat}
            onWeb={openCommunityWeb} onVerify={handleReactiveVerify}
            verifyNeeded={cfAttentionNeeded} lastVerifiedAtMs={lastVerifiedAtMs}
          >
          <div
            ref={splitContainerRef}
            className="relative flex flex-1 min-w-0 h-full"
            style={
              {
                "--lindo-topbar-left-inset": `${topbarLeftInsetPx}px`,
                "--lindo-feed-topbar-extra-left": `${feedTopbarExtraLeftPx}px`,
                "--lindo-reader-topbar-extra-left": `${readerTopbarExtraLeftPx}px`,
                "--lindo-open-topics-left-inset": `${openTopicsLeftInsetPx}px`,
                "--lindo-right-pane-left-inset": `${rightPaneLeftInsetPx}px`,
              } as React.CSSProperties
            }
          >
            {currentTab === "PROFILE" && !profileWorkbenchActive ? (
              <ProfileSettingsView
                onDiagnosticChat={openChat}
                isAuthorized={isAuthorized}
                isDark={isDark}
                currentUser={currentUser}
                profileBadges={profileBadges}
                profileBadgesLoading={
                  isAuthorized &&
                  Boolean(currentUser?.username?.trim()) &&
                  profileBadges.length === 0 &&
                  (profileBadgesLoading || profileBadgesAttemptedOwner !== (currentUser?.username?.trim() || ""))
                }
                savedAccounts={savedAccounts}
                preferences={preferences}
                readFloors={readFloors}
                drafts={drafts}
                knownTopics={topics}
                onUpdatePreferences={updatePreferences}
                onToggleDark={toggleDarkPref}
                systemDark={systemPrefersDark}
                onSelectAppIcon={handleSelectAppIcon}
                appIconStatus={appIconStatus}
                onRequestLogin={() =>
                  requestGuestLogin(
                    PROFILE_GUEST_LOGIN_PROMPT.title,
                    PROFILE_GUEST_LOGIN_PROMPT.subtitle
                  )
                }
                onOpenAuthSheet={openAccountManagement}
                onOpenQrLoginSheet={() => {
                  setQrLoginInitialMode(isAuthorized ? "generate" : "redeem");
                  setShowQrLoginModal(true);
                }}
                onRequestGuestLogin={requestGuestLogin}
                onOpenInAppUrl={handleOpenInAppUrl}
                onRequestLogout={() => setShowLogoutConfirm(true)}
                onOpenTopicById={(tid, title, floor, opts) => {
                  // 「我的」个人中心里的话题入口：开启增强阅读时改用弹窗。
                  if (preferencesRef.current.enhanceReading === true) {
                    openEnhancedTopic(tid, title, floor ?? 0);
                    return;
                  }
                  setHomeReaderHistory([]);
                  openTopicById(tid, title, floor, Boolean(floor && floor > 0), false, { newTab: opts?.newTab });
                }}
                onOpenWorkbench={(section, opts) => {
                  setProfileWorkbench(section);
                  if (opts?.activityFilter) {
                    setProfileWorkbenchActivityFilter(opts.activityFilter);
                    requestProfileWorkbenchActivity();
                  }
                  setProfilePreviewDraft(null);
                  setNarrowShowingReader(false);
                  setFeedCollapsed(false);
                  setProfileReaderCollapsed(false);
                }}
                onStartPm={(recipient) => {
                  if (!isAuthorized) {
                    requestGuestLogin("登录后发送私信", `登录后继续给 @${recipient} 写私信`, {kind:"pm", recipient});
                    return;
                  }
                  setPendingPmRecipient(recipient);
                  setNarrowShowingReader(false);
                  setCurrentTab("MESSAGES");
                }}
                pinnedTopics={pinnedTopics}
                onUnpinTopic={unpinTopic}
                onMovePinnedTopic={movePinnedTopic}
                onResumeComposerDraft={(req) => launchOrAppendComposer(req)}
                onInspectUser={(uname) => setInspectedUsername(uname)}
                onInspectBadge={(b) => setInspectedBadge(b)}
                onHistoryCleared={() => setReadFloors({})}
                onDraftsChanged={() => syncFromRustState()}
                onProfileUpdated={() => syncFromRustState()}
                updateInfo={updateInfo}
                checkingUpdate={update.checking}
                onCheckUpdate={() => {
                  setUpdateError(null);
                  void update.checkManually();
                }}
                checkingBetaUpdate={checkingBetaUpdate}
                installingBetaUpdate={installingBetaUpdate}
                betaUpdateProgress={installingBetaUpdate ? updateProgress : null}
                onConfirmBetaUpdate={() => {
                  void handleConfirmBetaUpdate();
                }}
                onOpenMessages={() => {
                  setNarrowShowingReader(false);
                  setCurrentTab("MESSAGES");
                }}
                openSheetRequest={profileOpenRequest}
                onConsumeOpenSheetRequest={() => setProfileOpenRequest(null)}
                resetNonce={uiSignals.profileResetSeq}
                lastVerifiedAtMs={lastVerifiedAtMs}
                onTriggerVerify={handleReactiveVerify}
              />
            ) : isWideLayout || currentTab === "DISCOVER" || viewingChat ? (
              (() => {
                const workspaceWidthPx = activeWorkspaceWidthPx;
                const safeSplitFraction = sanitizeSplitFraction(preferences.splitFraction);
                const splitFractionPct = Math.round(safeSplitFraction * 1000) / 10;
                const leftSplitPx = Math.max(320, Math.round(workspaceWidthPx * safeSplitFraction));
                const rightSplitPx = Math.max(360, workspaceWidthPx - leftSplitPx);
                const centeredFeedMaxWidthPx = readerCollapsed ? 820 : Math.max(leftSplitPx, 820);
                const winCenteredTrackNeedsInset = readerCollapsed && workspaceWidthPx < 1100;
                const rightPaneEffectiveWidthPx = feedCollapsed ? workspaceWidthPx : rightSplitPx;
                const winReaderNeedsInset = !hasOpenTopicBar && rightPaneEffectiveWidthPx < 1220;
                const lockLeftInnerWidth = !isDraggingSplit && (feedCollapsed || paneAnimKind === "feed");
                const lockRightInnerWidth = !isDraggingSplit && (readerCollapsed || paneAnimKind === "reader");
                return (
              <>
                {/* 左栏：首页话题流、发现或消息中心（收起右栏时丝滑居中，收起左栏时锁定宽度 GPU 位移零重排） */}
                <div
                  ref={leftPaneRef}
                  data-pane="left"
                  inert={viewingChat && feedCollapsed}
                  data-collapsed={feedCollapsed ? "true" : "false"}
                  data-centered={readerCollapsed ? "true" : "false"}
                  className={`lindo-split-pane relative h-full shrink-0 overflow-hidden ${
                    isDraggingSplit ? "lindo-split-pane--dragging" : ""
                  } ${feedCollapsed ? "pointer-events-none" : ""}`}
                  style={{
                    width: feedCollapsed
                      ? "0px"
                      : readerCollapsed
                        ? "100%"
                        : `${splitFractionPct}%`,
                    opacity: feedCollapsed ? 0 : 1,
                    willChange: !isDraggingSplit && paneAnimKind !== null ? "width, opacity" : undefined,
                  }}
                >
                  <div
                    className="lindo-split-pane-inner relative h-full"
                    style={
                      lockLeftInnerWidth
                        ? {
                            width: `${leftSplitPx}px`,
                            transform: feedCollapsed
                              ? "translate3d(-24px, 0, 0)"
                              : "translate3d(0, 0, 0)",
                            contain: "layout paint",
                          }
                        : {
                            width: "100%",
                            minWidth: isDraggingSplit ? 320 : undefined,
                          }
                    }
                  >
                  {currentTab === "DISCOVER" ? (
                    <DiscoverView
                      key={communityOwner}
                      session={discoverSession}
                      readerCollapsed={readerCollapsed}
                      winCaptionInset={readerCollapsed}
                      onToggleReaderCollapse={canToggleReader ? toggleReaderCollapse : undefined}
                      selectedTopicId={discoverReading ? activeSummary?.id : undefined}
                      categories={categories}
                      isAuthorized={isAuthorized}
                      keepOpenTopics={Boolean(preferences.keepOpenTopics)}
                      sectionOrder={preferences.discoverSectionOrder}
                      onSelectTopic={handleSelectTopicFromHomeWide}
                      onSelectCategoryInHome={(catId) => {
                        const decision = resolveRestrictedCategorySelection(catId, categories, isAuthorized);
                        if (decision.blocked) {
                          requestGuestLogin(decision.prompt.title, decision.prompt.subtitle, catId ? {kind:"category",id:catId} : undefined);
                          return;
                        }
                        setSelectedCategoryId(catId);
                        setCurrentTab("HOME");
                      }}
                      onSelectTagInHome={(tg) => {
                        setSelectedTag(tg);
                        setCurrentTab("HOME");
                      }}
                      onOpenGlobalSearch={() => setShowGlobalSearch(true)}
                      onOpenPortalUrl={(url, requiresAuth, gTitle, gSub) => {
                        if (requiresAuth && !isAuthorized) {
                          requestGuestLogin(gTitle, gSub);
                        } else if (/^https?:\/\/linux\.do\/badges\/?$/i.test(url.trim())) {
                          setShowSiteBadgesModal(true);
                        } else if (url === "https://linux.do/apps") {
                          setCommunity({ page: "apps" });
                        } else if (url === "https://wiki.linux.do/") {
                          setCommunity({ page: "wiki" });
                        } else if (url.includes("linux.do")) {
                          handleOpenInAppUrl(url);
                        } else {
                          openUrl(url);
                        }
                      }}
                      lastVerifiedAtMs={lastVerifiedAtMs}
                      onTriggerVerify={handleReactiveVerify}
                      manualRefreshNonce={uiSignals.discoverManualRefreshSeq}
                      onRefreshStateChange={setDiscoverRefreshState}
                    />
                  ) : currentTab === "MESSAGES" ? (
                    <MessagesView
                      key={currentUser?.username ?? "guest"}
                      echRoutingMode={preferences.echRoutingMode}
                      onSwitchNetworkMode={handleSwitchNetworkMode}
                      isAuthorized={isAuthorized}
                      isDark={isDark}
                      currentUser={currentUser}
                      selectedTopicId={viewingChat ? null : msgSummary?.id ?? null}
                      unreadCount={notifications}
                      pmUnreadCount={privateMessages}
                      chatUnread={chatUnread}
                      chatUnreadCount={chatUnreadCount}
                      pmRefreshNonce={uiSignals.pmRefreshSeq}
                      notifRefreshNonce={uiSignals.notifRefreshSeq}
                      tabActivateNonce={uiSignals.messagesTabTapSeq}
                      jumpNonce={uiSignals.messageJumpSeq}
                      manualRefreshNonce={uiSignals.messagesManualRefreshSeq}
                      requestedSubTab={requestedMessagesSubTab}
                      onConsumeRequestedSubTab={() => setRequestedMessagesSubTab(null)}
                      onActiveSubTabChange={setMessagesActiveSubTab}
                      onRefreshStateChange={setMessagesRefreshState}
                      initialComposeRecipient={pendingPmRecipient}
                      onConsumeInitialRecipient={() => setPendingPmRecipient(null)}
                      onOpenNotificationTopic={(tid, title, postNum, opts) => {
                        // 通知中心点击话题：开启增强阅读时弹窗打开并定位到对应楼层。
                        if (preferencesRef.current.enhanceReading === true) {
                          openEnhancedTopic(
                            tid,
                            title,
                            postNum && postNum > 0 ? postNum : 0
                          );
                          return;
                        }
                        setMsgReaderHistory([]);
                        openMessageTopicById(tid, title, postNum, Boolean(postNum && postNum > 0), Boolean(opts?.focusFooter));
                      }}
                      onInspectUser={(uname) => setInspectedUsername(uname)}
                      onInspectBadge={(b) => setInspectedBadge(b)}
                      onOpenAuth={() =>
                        requestGuestLogin(
                          MESSAGES_GUEST_LOGIN_PROMPT.title,
                          MESSAGES_GUEST_LOGIN_PROMPT.subtitle
                        )
                      }
                      chat={chatTab}
                      onOpenChat={openChat}
                      onTriggerVerify={handleReactiveVerify}
                      cfAttentionNeeded={cfAttentionNeeded && !cfAttentionDismissed}
                      lastVerifiedAtMs={lastVerifiedAtMs}
                      readerCollapsed={readerCollapsed}
                      winCaptionInset={winCenteredTrackNeedsInset}
                      centeredFeedMaxWidthPx={centeredFeedMaxWidthPx}
                      onToggleReaderCollapse={isWideLayout ? toggleReaderCollapse : undefined}
                    />
                  ) : profileWorkbenchActive && profileWorkbench ? (
                    <ProfileWorkbenchPane
                      key={`workbench:${currentUser?.username ?? "guest"}`}
                      section={profileWorkbench}
                      initialActivityFilter={profileWorkbenchActivityFilter}
                      activityRequestNonce={uiSignals.profileWorkbenchActivitySeq}
                      isAuthorized={isAuthorized}
                      currentUser={currentUser}
                      readFloors={readFloors}
                      drafts={drafts}
                      knownTopics={topics}
                      selectedTopicId={
                        profilePreviewDraft ? null : activeSummary?.id ?? null
                      }
                      selectedDraftKey={profilePreviewDraft?.canonicalKey ?? null}
                      keepOpenTopics={Boolean(preferences.keepOpenTopics)}
                      readerCollapsed={readerCollapsed}
                      winCaptionInset={winCenteredTrackNeedsInset}
                      centeredFeedMaxWidthPx={centeredFeedMaxWidthPx}
                      lastVerifiedAtMs={lastVerifiedAtMs}
                      onSelectSection={(sec) => {
                        setProfileWorkbench(sec);
                      }}
                      onBackToProfile={() => {
                        setProfileWorkbench(null);
                        setProfilePreviewDraft(null);
                        setNarrowShowingReader(false);
                        setFeedCollapsed(false);
                      }}
                      onOpenTopicById={(tid, title, floor, opts) => {
                        // 资料页等入口打开话题：开启增强阅读时改用弹窗。
                        if (preferencesRef.current.enhanceReading === true) {
                          openEnhancedTopic(tid, title, floor ?? 0);
                          return;
                        }
                        setHomeReaderHistory([]);
                        setProfilePreviewDraft(null);
                        openTopicById(tid, title, floor, false, false, {
                          newTab: opts?.newTab,
                          stayInCurrentTab: true,
                        });
                      }}
                      onSelectStandaloneDraft={(draft) => {
                        setProfilePreviewDraft(draft);
                        if (draft) {
                          setProfileReaderCollapsed(false);
                        }
                      }}
                      onResumeComposerDraft={(req) => launchOrAppendComposer(req)}
                      onOpenMessages={() => {
                        setNarrowShowingReader(false);
                        setCurrentTab("MESSAGES");
                      }}
                      onRequestGuestLogin={(title, subtitle) => requestGuestLogin(title, subtitle)}
                      onHistoryCleared={() => setReadFloors({})}
                      onDraftsChanged={() => {
                        void syncFromRustState();
                      }}
                      onTriggerVerify={handleReactiveVerify}
                      onToggleReaderCollapse={toggleReaderCollapse}
                      externalDeletedDraftNonce={externalDeletedDraftNonce}
                    />
                  ) : (
                    <HomeFeedPane
                      networkSettings={<NetworkRoutingSetting mode={preferences.echRoutingMode}
                        onSelect={(echRoutingMode) => updatePreferences({ ...preferences, echRoutingMode })} />}
                      echRoutingMode={preferences.echRoutingMode}
                      onSwitchNetworkMode={handleSwitchNetworkMode}
                      scrollToTopNonce={uiSignals.homeFeedScrollToTopSeq}
                      savedScrollTopRef={homeFeedScrollTopRef}
                      showHomeMotto={preferences.showHomeMotto}
                      topics={topics}
                      categories={categories}
                      currentSort={currentSort}
                      latestSubFilter={latestSubFilter}
                      onSelectLatestSubFilter={handleSelectLatestSubFilter}
                      topPeriod={topPeriod}
                      selectedCategoryId={selectedCategoryId}
                      selectedTag={selectedTag}
                      selectedTopicId={activeSummary?.id ?? null}
                      isAuthorized={isAuthorized}
                      currentUser={currentUser}
                      unreadNotificationCount={messageBadgeCount}
                      pendingNewCount={pendingNewCount}
                      isLoading={feedLoading}
                      isLoadingMore={loadingMoreTopics}
                      hasMore={hasMoreTopics}
                      errorMessage={feedError}
                      errorIsChallenge429={feedErrorIsChallenge429}
                      retryAt={feedRetryAt}
                      loadMoreError={loadMoreError}
                      loadMoreErrorIsChallenge429={loadMoreErrorIsChallenge429}
                      loadMoreRetryAt={loadMoreRetryAt}
                      cfAttentionNeeded={cfAttentionNeeded && !cfAttentionDismissed}
                      isCompact={preferences.compactFeed}
                      defaultSearchExpanded={preferences.defaultSearchExpanded}
                      readFloors={readFloors}
                      onSelectSort={handleSelectSort}
                      onSelectTopPeriod={handleSelectTopPeriod}
                      onSelectCategory={handleSelectHomeCategory}
                      onSelectTag={setSelectedTag}
                      onSelectTopic={handleSelectTopicFromHomeWide}
                      onRefresh={() => {
                        markManualRetryIntent();
                        loadFeed({ reason: "manual" });
                      }}
                      onApplyPendingNew={applyPendingNewTopicsNow}
                      onLoadMore={handleLoadMoreTopics}
                      onToggleCompact={() =>
                        updatePreferences({
                          ...preferences,
                          compactFeed: !preferences.compactFeed,
                        })
                      }
                      onOpenSearch={() => setShowGlobalSearch(true)}
                      onOpenNotifications={() => {
                        setNarrowShowingReader(false);
                        setCurrentTab("MESSAGES");
                      }}
                      onOpenAuth={() => requestGuestLogin()}
                      onTriggerVerify={handleReactiveVerify}
                      readerCollapsed={readerCollapsed}
                      winCaptionInset={winCenteredTrackNeedsInset}
                      centeredFeedMaxWidthPx={centeredFeedMaxWidthPx}
                      onToggleReaderCollapse={toggleReaderCollapse}
                      keepOpenTopics={Boolean(preferences.keepOpenTopics)}
                      pendingFeedNewTopicsOnly={preferences.pendingFeedNewTopicsOnly === true}
                      customTopMode={customTopUiOpen}
                      customTopAppliedRange={customTopAppliedRange}
                      onToggleCustomTopMode={handleToggleCustomTopMode}
                      onApplyCustomTopRange={handleApplyCustomTopRange}
                      onRequestCustomTopGuestLogin={handleRequestCustomTopGuestLogin}
                      sidebarCollapsed={sidebarCollapsed}
                      onToggleSidebar={showSidebarToggleButton ? toggleSidebar : undefined}
                      topHeaderCollapsed={homeTopHeaderCollapsed}
                      onToggleTopHeader={showTopHeaderToggleButton ? toggleHomeTopHeader : undefined}
                    />
                  )}
                  </div>
                </div>

                {/* 分栏拖动热区，双击恢复默认比例 */}
                {!feedCollapsed && !readerCollapsed && (
                  <div className="relative z-30 h-full w-0 shrink-0 select-none">
                    <div
                      role="separator"
                      aria-orientation="vertical"
                      aria-label="左右拖动调整栏宽，双击恢复默认比例"
                      title="左右拖动调整栏宽 · 双击恢复默认"
                      onMouseDown={startSplitDrag}
                      onDoubleClick={() =>
                        updatePreferences({ ...preferences, splitFraction: 0.42 })
                      }
                      className="group absolute inset-y-0 -left-[6px] w-[12px] cursor-col-resize"
                    >
                      <div
                        className={`pointer-events-none mx-auto h-full w-[2px] transition-opacity duration-150 ${
                          isDraggingSplit
                            ? "opacity-100"
                            : "opacity-0 group-hover:opacity-90"
                        }`}
                        style={{ backgroundColor: "var(--brand-gold)" }}
                      />
                      <div
                        className={`absolute left-1/2 -translate-x-1/2 -translate-y-1/2 flex h-[38px] w-[18px] items-center justify-center rounded-full shadow-md transition-[opacity,border-color,background-color] duration-150 ${
                          isDraggingSplit
                            ? "pointer-events-auto opacity-100"
                            : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100"
                        }`}
                        style={{
                          top: "50%",
                          backgroundColor: "var(--card-surface)",
                          border: isDraggingSplit
                            ? "1px solid var(--brand-gold)"
                            : "1px solid color-mix(in srgb, var(--brand-gold) 45%, var(--hairline))",
                          color: isDraggingSplit ? "var(--brand-gold)" : "var(--ink-secondary)",
                          boxShadow: isDraggingSplit
                            ? "0 0 0 2px color-mix(in srgb, var(--brand-gold) 22%, transparent), 0 4px 12px rgba(0, 0, 0, 0.28)"
                            : "0 2px 8px rgba(0, 0, 0, 0.22)",
                        }}
                      >
                        <svg width="12" height="16" viewBox="0 0 12 16" fill="none" aria-hidden="true">
                          <path
                            d="M4.2 5.2L1.6 8L4.2 10.8M7.8 5.2L10.4 8L7.8 10.8"
                            stroke="currentColor"
                            strokeWidth="1.45"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                          <path
                            d="M6 4.2V11.8"
                            stroke="currentColor"
                            strokeWidth="1.35"
                            strokeLinecap="round"
                            opacity="0.65"
                          />
                        </svg>
                      </div>
                    </div>
                  </div>
                )}

                {(splitWorkspace || viewingChat) && (
                /* 宽屏右栏：上方可滚动阅读器（收起左栏时丝滑居中，收起右栏时锁定宽度滑出零重排） */
                <div
                  data-pane="right"
                  inert={viewingChat && readerCollapsed}
                  data-collapsed={readerCollapsed ? "true" : "false"}
                  data-centered={feedCollapsed ? "true" : "false"}
                  className={`lindo-split-pane relative flex flex-1 min-w-0 h-full flex-col overflow-hidden ${
                    isDraggingSplit ? "lindo-split-pane--dragging" : ""
                  } ${readerCollapsed ? "pointer-events-none" : ""}`}
                  style={{
                    opacity: readerCollapsed ? 0 : 1,
                    willChange: !isDraggingSplit && paneAnimKind !== null ? "opacity" : undefined,
                  }}
                >
                  <div
                    className="lindo-split-pane-inner relative flex flex-1 min-h-0 flex-col"
                    style={
                      lockRightInnerWidth
                        ? {
                            width: `${rightSplitPx}px`,
                            minWidth: `${rightSplitPx}px`,
                            transform: readerCollapsed
                              ? "translate3d(24px, 0, 0)"
                              : "translate3d(0, 0, 0)",
                            contain: "layout paint",
                          }
                        : {
                            width: "100%",
                          }
                    }
                  >
                    {viewingChat ? (
                      <ChatPane part="room" />
                    ) : profileWorkbenchActive && profilePreviewDraft ? (
                      <ProfileDraftPreviewPane
                        draft={profilePreviewDraft}
                        winCaptionInset={winReaderNeedsInset}
                        onContinueEdit={(req) => launchOrAppendComposer(req)}
                        onDeleteDraft={handleDeleteStandaloneDraft}
                      />
                    ) : (
                      <>
                    {renderOpenTopics(activeRightSummary?.id, true)}
                    <TopicReaderPane
                      echRoutingMode={preferences.echRoutingMode}
                      onSwitchNetworkMode={handleSwitchNetworkMode}
                      winCaptionInset={winReaderNeedsInset}
                      isWideReader={isWideLayout}
                      readerFontFamily={preferences.readerFontFamily}
                      readerFontStep={preferences.readerFontStep}
                      readerWidthMode={preferences.readerWidthMode}
                      readerPaperMode={preferences.readerPaperMode}
                      onUpdateReaderTypography={handleUpdateReaderTypography}
                      allowFindShortcut={!readerCollapsed && !hasBlockingOverlay && !community && !feature}
                      showExactPostTime={preferences.showExactPostTime === true}
                      expandFloorRepliesByDefault={preferences.expandFloorRepliesByDefault === true}
                      flatPostStreamLayout={preferences.flatPostStreamLayout === true}
                      verticalFloorScrubber={preferences.verticalFloorScrubber === true}
                      quickImmersiveReader={preferences.quickImmersiveReader !== false}
                      defaultImmersiveReader={preferences.defaultImmersiveReader === true}
                      quickSilentBookmark={preferences.quickSilentBookmark === true}
                      showPostSignatures={preferences.showPostSignatures !== false}
                      playAnimatedSignatures={
                        preferences.playAnimatedSignatures !== false &&
                        preferences.themeStyle !== "lightweight"
                      }
                      compactAdjacentReplyQuote={preferences.compactAdjacentReplyQuote !== false}
                      onViewportFloor={rememberOpenFloor}
                      onViewportScroll={rememberTabScroll}
                      resumeScrollTop={viewingMessage ? messageResumeTop : homeResumeTop}
                      pauseLiveUpdates={pauseTimings || Boolean(composerReq || guestPrompt) || showAuthModal || showQrLoginModal || authCompleting || switchingBusy}
                      pauseReaderTracking={Boolean(enhancedTopic)}
                      summary={activeRightSummary}
                      detail={activeRightDetail}
                      isLoading={activeRightLoading}
                      isFilterSwitching={
                        currentTab === "MESSAGES" ? msgFilterLoading : readerFilterLoading
                      }
                      filterSettledNonce={
                        currentTab === "MESSAGES" ? uiSignals.msgFilterSettledSeq : uiSignals.filterSettledSeq
                      }
                      errorMessage={activeRightError}
                      errorIsChallenge429={
                        currentTab === "MESSAGES"
                          ? msgReaderErrorIsChallenge429
                          : readerErrorIsChallenge429
                      }
                      retryAt={currentTab === "MESSAGES" ? msgReaderRetryAt : readerRetryAt}
                      targetFloor={activeRightFloor}
                      highlightTargetFloor={activeRightFloorHighlight}
                      focusTargetFooter={activeRightFocusFooter}
                      targetJumpNonce={activeRightNonce}
                      targetInlineReply={activeRightInlineReply}
                      onlyOpFilter={activeRightOnlyOp}
                      summaryFilter={
                        currentTab === "MESSAGES" ? msgSummaryFilter : summaryFilter
                      }
                      isAuthorized={isAuthorized}
                      currentUser={currentUser}
                      isPinned={Boolean(activeRightSummary && pinnedTopicIdSet.has(activeRightSummary.id))}
                      onTogglePin={
                        activeRightSummary
                          ? () => togglePinTopic(activeRightSummary, activeRightDetail)
                          : undefined
                      }
                      confirmedReadFloor={Math.max(
                        activeRightDetail?.lastReadPostNumber ?? 0,
                        activeRightSummary ? readFloors[String(activeRightSummary.id)] ?? 0 : 0
                      )}
                      showBackButton={false}
                      canGoBackHistory={
                        currentTab === "MESSAGES"
                          ? msgReaderHistory.length > 0
                          : homeReaderHistory.length > 0
                      }
                      previousTopicTitle={
                        currentTab === "MESSAGES"
                          ? msgReaderHistory[msgReaderHistory.length - 1]?.summary.title ?? null
                          : homeReaderHistory[homeReaderHistory.length - 1]?.summary.title ?? null
                      }
                      onGoBackHistory={goBackInReaderHistory}
                      feedCollapsed={feedCollapsed}
                      onToggleFeedCollapse={canToggleFeed ? toggleFeedCollapse : undefined}
                      onCloseTopic={!preferences.keepOpenTopics && activeRightSummary ? () => closeOpenTopic(activeRightSummary.id, activeRightSummary.id) : undefined}
                      emptyPlaceholderText={
                        currentTab === "MESSAGES"
                          ? "选择左侧消息开始阅读"
                          : profileWorkbenchActive
                            ? "选择左侧条目开始阅读"
                            : undefined
                      }
                      onBack={() => {}}
                      onRefresh={(opts) => {
                        markManualRetryIntent();
                        const useInPlace = opts?.inPlace ?? true;
                        if (currentTab === "MESSAGES" && msgSummary) {
                          return openMessageTopic(msgSummary, {
                            floor: opts?.currentFloor ?? msgTargetFloor,
                            onlyOp: msgOnlyOp,
                            summary: msgSummaryFilter,
                            forceRefresh: true,
                            inPlace: useInPlace,
                          });
                        } else if (activeSummary) {
                          return openTopic(activeSummary, {
                            floor: opts?.currentFloor ?? targetFloor,
                            onlyOp: onlyOpFilter,
                            summary: summaryFilter,
                            forceRefresh: true,
                            inPlace: useInPlace,
                          });
                        }
                      }}
                      onToggleOnlyOp={() => {
                        if (currentTab === "MESSAGES" && msgSummary) {
                          openMessageTopic(msgSummary, {
                            onlyOp: !msgOnlyOp,
                            summary: false,
                            filterSwitch: true,
                          });
                        } else if (activeSummary) {
                          openTopic(activeSummary, {
                            onlyOp: !onlyOpFilter,
                            summary: false,
                            filterSwitch: true,
                          });
                        }
                      }}
                      onToggleSummaryFilter={() => {
                        if (currentTab === "MESSAGES" && msgSummary) {
                          openMessageTopic(msgSummary, {
                            onlyOp: false,
                            summary: !msgSummaryFilter,
                            filterSwitch: true,
                          });
                        } else if (activeSummary) {
                          openTopic(activeSummary, {
                            onlyOp: false,
                            summary: !summaryFilter,
                            filterSwitch: true,
                          });
                        }
                      }}
                      onAppendPosts={appendPostsToActiveReader}
                      onUpdateDetail={updateActiveReaderDetail}
                      onRemovePost={removePostFromActiveReader}
                      onOpenComposer={launchOrAppendComposer}
                      onInspectUser={handleInspectUser}
                      onInspectBadge={handleInspectBadge}
                      onOpenImageLightbox={handleOpenImageLightbox}
                      onNavigateTopicLink={navigateTopicLinkInReader}
                      onSelectCategory={handleSelectCategoryFromReader}
                      onSelectTag={handleSelectTagFromReader}
                      onOpenInAppUrl={handleOpenInAppUrl}
                      openExternalLinksInAppWindow={preferences.openExternalLinksInAppWindow === true}
                      onPmArchiveChanged={() => requestPmRefresh()}
                      onRequestGuestLogin={requestGuestLogin}
                      onTriggerVerify={handleReactiveVerify}
                      cfAttentionNeeded={cfAttentionNeeded && !cfAttentionDismissed}
                      onDismissCfAttention={() => setCfAttentionDismissed(true)}
                      onFloorSeen={handleFloorSeen}
                    />
                      </>
                    )}
                  </div>
                </div>
                )}
              </>
                );
              })()
            ) : currentTab === "MESSAGES" ? (
              <MessagesView
                key={currentUser?.username ?? "guest"}
                echRoutingMode={preferences.echRoutingMode}
                onSwitchNetworkMode={handleSwitchNetworkMode}
                isAuthorized={isAuthorized}
                isDark={isDark}
                currentUser={currentUser}
                selectedTopicId={null}
                unreadCount={notifications}
                pmUnreadCount={privateMessages}
                chatUnread={chatUnread}
                chatUnreadCount={chatUnreadCount}
                pmRefreshNonce={uiSignals.pmRefreshSeq}
                notifRefreshNonce={uiSignals.notifRefreshSeq}
                tabActivateNonce={uiSignals.messagesTabTapSeq}
                jumpNonce={uiSignals.messageJumpSeq}
                manualRefreshNonce={uiSignals.messagesManualRefreshSeq}
                requestedSubTab={requestedMessagesSubTab}
                onConsumeRequestedSubTab={() => setRequestedMessagesSubTab(null)}
                onActiveSubTabChange={setMessagesActiveSubTab}
                onRefreshStateChange={setMessagesRefreshState}
                initialComposeRecipient={pendingPmRecipient}
                onConsumeInitialRecipient={() => setPendingPmRecipient(null)}
                onOpenNotificationTopic={(tid, title, postNum, opts) => {
                  // 通知中心点击话题：开启增强阅读时弹窗打开并定位到对应楼层。
                  if (preferencesRef.current.enhanceReading === true) {
                    openEnhancedTopic(
                      tid,
                      title,
                      postNum && postNum > 0 ? postNum : 0
                    );
                    return;
                  }
                  setHomeReaderHistory([]);
                  openTopicById(tid, title, postNum, Boolean(postNum && postNum > 0), Boolean(opts?.focusFooter));
                }}
                onInspectUser={(uname) => setInspectedUsername(uname)}
                onInspectBadge={(b) => setInspectedBadge(b)}
                onOpenAuth={() =>
                  requestGuestLogin(
                    MESSAGES_GUEST_LOGIN_PROMPT.title,
                    MESSAGES_GUEST_LOGIN_PROMPT.subtitle
                  )
                }
                onOpenChat={openChat}
                onTriggerVerify={handleReactiveVerify}
                cfAttentionNeeded={cfAttentionNeeded && !cfAttentionDismissed}
                lastVerifiedAtMs={lastVerifiedAtMs}
                winCaptionInset
              />
            ) : profileWorkbenchActive && profileWorkbench ? (
              <ProfileWorkbenchPane
                key={`workbench-narrow:${currentUser?.username ?? "guest"}`}
                section={profileWorkbench}
                initialActivityFilter={profileWorkbenchActivityFilter}
                activityRequestNonce={uiSignals.profileWorkbenchActivitySeq}
                isAuthorized={isAuthorized}
                currentUser={currentUser}
                readFloors={readFloors}
                drafts={drafts}
                knownTopics={topics}
                selectedTopicId={null}
                selectedDraftKey={null}
                keepOpenTopics={Boolean(preferences.keepOpenTopics)}
                winCaptionInset
                lastVerifiedAtMs={lastVerifiedAtMs}
                onSelectSection={(sec) => {
                  setProfileWorkbench(sec);
                }}
                onBackToProfile={() => {
                  setProfileWorkbench(null);
                  setProfilePreviewDraft(null);
                  setNarrowShowingReader(false);
                }}
                onOpenTopicById={(tid, title, floor, opts) => {
                  // 资料页等入口打开话题：开启增强阅读时改用弹窗。
                  if (preferencesRef.current.enhanceReading === true) {
                    openEnhancedTopic(tid, title, floor ?? 0);
                    return;
                  }
                  setHomeReaderHistory([]);
                  setProfilePreviewDraft(null);
                  openTopicById(tid, title, floor, false, false, {
                    newTab: opts?.newTab,
                    stayInCurrentTab: true,
                  });
                }}
                onSelectStandaloneDraft={(draft) => {
                  setProfilePreviewDraft(draft);
                  if (draft) {
                    setNarrowShowingReader(true);
                  }
                }}
                onResumeComposerDraft={(req) => launchOrAppendComposer(req)}
                onOpenMessages={() => {
                  setNarrowShowingReader(false);
                  setCurrentTab("MESSAGES");
                }}
                onRequestGuestLogin={(title, subtitle) => requestGuestLogin(title, subtitle)}
                onHistoryCleared={() => setReadFloors({})}
                onDraftsChanged={() => {
                  void syncFromRustState();
                }}
                onTriggerVerify={handleReactiveVerify}
                externalDeletedDraftNonce={externalDeletedDraftNonce}
              />
            ) : (
              <HomeFeedPane
                scrollToTopNonce={uiSignals.homeFeedScrollToTopSeq}
                savedScrollTopRef={homeFeedScrollTopRef}
                openTopicBar={renderOpenTopics()}
                showHomeMotto={preferences.showHomeMotto}
                topics={topics}
                categories={categories}
                currentSort={currentSort}
                latestSubFilter={latestSubFilter}
                onSelectLatestSubFilter={handleSelectLatestSubFilter}
                topPeriod={topPeriod}
                selectedCategoryId={selectedCategoryId}
                selectedTag={selectedTag}
                selectedTopicId={activeSummary?.id ?? null}
                isAuthorized={isAuthorized}
                currentUser={currentUser}
                unreadNotificationCount={messageBadgeCount}
                pendingNewCount={pendingNewCount}
                isLoading={feedLoading}
                isLoadingMore={loadingMoreTopics}
                hasMore={hasMoreTopics}
                errorMessage={feedError}
                networkSettings={<NetworkRoutingSetting mode={preferences.echRoutingMode}
                  onSelect={(echRoutingMode) => updatePreferences({ ...preferences, echRoutingMode })} />}
                echRoutingMode={preferences.echRoutingMode}
                onSwitchNetworkMode={handleSwitchNetworkMode}
                errorIsChallenge429={feedErrorIsChallenge429}
                retryAt={feedRetryAt}
                loadMoreError={loadMoreError}
                loadMoreErrorIsChallenge429={loadMoreErrorIsChallenge429}
                loadMoreRetryAt={loadMoreRetryAt}
                cfAttentionNeeded={cfAttentionNeeded && !cfAttentionDismissed}
                isCompact={preferences.compactFeed}
                defaultSearchExpanded={preferences.defaultSearchExpanded}
                readFloors={readFloors}
                onSelectSort={handleSelectSort}
                onSelectTopPeriod={handleSelectTopPeriod}
                onSelectCategory={handleSelectHomeCategory}
                onSelectTag={setSelectedTag}
                onSelectTopic={handleSelectTopicFromHomeNarrow}
                onRefresh={() => { markManualRetryIntent(); void loadFeed({ reason: "manual" }); }}
                onApplyPendingNew={applyPendingNewTopicsNow}
                onLoadMore={handleLoadMoreTopics}
                onToggleCompact={() =>
                  updatePreferences({ ...preferences, compactFeed: !preferences.compactFeed })
                }
                onOpenSearch={() => setShowGlobalSearch(true)}
                onOpenNotifications={() => {
                  setNarrowShowingReader(false);
                  setCurrentTab("MESSAGES");
                }}
                onOpenAuth={() => requestGuestLogin()}
                onTriggerVerify={handleReactiveVerify}
                keepOpenTopics={Boolean(preferences.keepOpenTopics)}
                pendingFeedNewTopicsOnly={preferences.pendingFeedNewTopicsOnly === true}
                customTopMode={customTopUiOpen}
                customTopAppliedRange={customTopAppliedRange}
                onToggleCustomTopMode={handleToggleCustomTopMode}
                onApplyCustomTopRange={handleApplyCustomTopRange}
                onRequestCustomTopGuestLogin={handleRequestCustomTopGuestLogin}
                winCaptionInset
                sidebarCollapsed={sidebarCollapsed}
                onToggleSidebar={showSidebarToggleButton ? toggleSidebar : undefined}
                topHeaderCollapsed={homeTopHeaderCollapsed}
                onToggleTopHeader={showTopHeaderToggleButton ? toggleHomeTopHeader : undefined}
              />
            )}
            {!isWideLayout && narrowShowingReader && profileWorkbenchActive && profilePreviewDraft ? (
              <div
                className="absolute inset-0 z-20 flex flex-col min-w-0 h-full"
                style={{ backgroundColor: "var(--canvas)" }}
              >
                <ProfileDraftPreviewPane
                  draft={profilePreviewDraft}
                  showBackButton
                  winCaptionInset
                  onBack={() => {
                    setNarrowShowingReader(false);
                    setProfilePreviewDraft(null);
                  }}
                  onContinueEdit={(req) => launchOrAppendComposer(req)}
                  onDeleteDraft={handleDeleteStandaloneDraft}
                />
              </div>
            ) : !isWideLayout && narrowShowingReader && activeSummary && (
              <div
                className="absolute inset-0 z-20 flex flex-col min-w-0 h-full"
                style={{ backgroundColor: "var(--canvas)" }}
              >
                {renderOpenTopics(activeSummary.id, true)}
                <TopicReaderPane
                  echRoutingMode={preferences.echRoutingMode}
                  onSwitchNetworkMode={handleSwitchNetworkMode}
                  winCaptionInset={!hasOpenTopicBar}
                  isWideReader={false}
                  readerFontFamily={preferences.readerFontFamily}
                  readerFontStep={preferences.readerFontStep}
                  readerWidthMode={preferences.readerWidthMode}
                  readerPaperMode={preferences.readerPaperMode}
                  onUpdateReaderTypography={handleUpdateReaderTypography}
                  allowFindShortcut={!hasBlockingOverlay && !community && !feature}
                  showExactPostTime={preferences.showExactPostTime === true}
                  expandFloorRepliesByDefault={preferences.expandFloorRepliesByDefault === true}
                  flatPostStreamLayout={preferences.flatPostStreamLayout === true}
                  verticalFloorScrubber={preferences.verticalFloorScrubber === true}
                  quickImmersiveReader={preferences.quickImmersiveReader !== false}
                  defaultImmersiveReader={preferences.defaultImmersiveReader === true}
                  quickSilentBookmark={preferences.quickSilentBookmark === true}
                  showPostSignatures={preferences.showPostSignatures !== false}
                  playAnimatedSignatures={
                    preferences.playAnimatedSignatures !== false &&
                    preferences.themeStyle !== "lightweight"
                  }
                  compactAdjacentReplyQuote={preferences.compactAdjacentReplyQuote !== false}
                  onViewportFloor={rememberOpenFloor}
                  onViewportScroll={rememberTabScroll}
                  resumeScrollTop={homeResumeTop}
                  pauseLiveUpdates={pauseTimings || Boolean(composerReq || guestPrompt) || showAuthModal || showQrLoginModal || authCompleting || switchingBusy}
                  pauseReaderTracking={Boolean(enhancedTopic)}
                  summary={activeSummary}
                  detail={activeDetail}
                  isLoading={readerLoading}
                  isFilterSwitching={readerFilterLoading}
                  filterSettledNonce={uiSignals.filterSettledSeq}
                  errorMessage={readerError}
                  errorIsChallenge429={readerErrorIsChallenge429}
                  retryAt={readerRetryAt}
                  targetFloor={targetFloor}
                  highlightTargetFloor={targetFloorHighlight}
                  focusTargetFooter={targetFloorFocusFooter}
                  targetJumpNonce={uiSignals.targetJumpSeq}
                  targetInlineReply={targetInlineReply}
                  onlyOpFilter={onlyOpFilter}
                  summaryFilter={summaryFilter}
                  isAuthorized={isAuthorized}
                  currentUser={currentUser}
                  isPinned={Boolean(activeSummary && pinnedTopicIdSet.has(activeSummary.id))}
                  onTogglePin={() => togglePinTopic(activeSummary, activeDetail)}
                  confirmedReadFloor={Math.max(
                    activeDetail?.lastReadPostNumber ?? 0,
                    activeSummary ? readFloors[String(activeSummary.id)] ?? 0 : 0
                  )}
                  showBackButton={true}
                  canGoBackHistory={homeReaderHistory.length > 0}
                  previousTopicTitle={
                    homeReaderHistory[homeReaderHistory.length - 1]?.summary.title ?? null
                  }
                  onGoBackHistory={goBackInReaderHistory}
                  onBack={() => setNarrowShowingReader(false)}
                  onCloseTopic={!preferences.keepOpenTopics ? () => closeOpenTopic(activeSummary.id, activeSummary.id) : undefined}
                  onRefresh={(opts) => {
                    markManualRetryIntent();
                    return openTopic(activeSummary, {
                      floor: opts?.currentFloor ?? targetFloor,
                      onlyOp: onlyOpFilter,
                      summary: summaryFilter,
                      forceRefresh: true,
                      inPlace: opts?.inPlace ?? true,
                    });
                  }}
                  onToggleOnlyOp={() =>
                    openTopic(activeSummary, {
                      onlyOp: !onlyOpFilter,
                      summary: false,
                      filterSwitch: true,
                    })
                  }
                  onToggleSummaryFilter={() =>
                    openTopic(activeSummary, {
                      onlyOp: false,
                      summary: !summaryFilter,
                      filterSwitch: true,
                    })
                  }
                  onAppendPosts={appendPostsToHomeReader}
                  onUpdateDetail={updateHomeReaderDetail}
                  onRemovePost={removePostFromHomeReader}
                  onOpenComposer={launchOrAppendComposer}
                  onInspectUser={handleInspectUser}
                  onInspectBadge={handleInspectBadge}
                  onOpenImageLightbox={handleOpenImageLightbox}
                  onNavigateTopicLink={navigateTopicLinkInReader}
                  onSelectCategory={handleSelectCategoryFromReader}
                  onSelectTag={handleSelectTagFromReader}
                  onOpenInAppUrl={handleOpenInAppUrl}
                  openExternalLinksInAppWindow={preferences.openExternalLinksInAppWindow === true}
                  onPmArchiveChanged={() => requestPmRefresh()}
                  onRequestGuestLogin={requestGuestLogin}
                  onTriggerVerify={handleReactiveVerify}
                  cfAttentionNeeded={cfAttentionNeeded && !cfAttentionDismissed}
                  onDismissCfAttention={() => setCfAttentionDismissed(true)}
                  onFloorSeen={handleFloorSeen}
                />
              </div>
            )}
            {(() => {
              // 增强阅读弹窗打开时同样隐藏悬浮刷新按钮。
              const hasFloatingRefreshBlocker = Boolean(
                composerReq ||
                  showGlobalSearch ||
                  lightboxState ||
                  enhancedTopic ||
                  showAuthModal ||
                  showQrLoginModal ||
                  showLogoutConfirm ||
                  showSiteBadgesModal ||
                  inspectedUsername ||
                  inspectedBadge ||
                  guestPrompt ||
                  betaModalInfo ||
                  verifyActive
              );
              if (
                preferences.floatingRefreshButton !== true ||
                viewingChat ||
                currentTab === "PROFILE" ||
                hasFloatingRefreshBlocker
              ) {
                return null;
              }
              const homeTargetsReader =
                readingForum &&
                Boolean(activeSummary) &&
                ((!isWideLayout && narrowShowingReader) || (isWideLayout && feedCollapsed));
              const messagesTargetsReader =
                currentTab === "MESSAGES" &&
                Boolean(msgSummary) &&
                isWideLayout &&
                feedCollapsed;

              let targetLabel = "刷新首页列表";
              let floatingBusy = feedLoading;
              let floatingFailed = Boolean(feedError);
              let floatingResetKey: string | number = `home-feed-${currentSort}-${selectedCategoryId ?? "all"}-${selectedTag ?? ""}`;
              let handleFloatingRefresh = () => {
                requestHomeFeedScrollToTop();
                markManualRetryIntent();
                if (pendingNewCount > 0) {
                  applyPendingNewTopicsNow();
                } else {
                  void loadFeed({ reason: "manual", bypassShortCache: true });
                }
              };

              if (homeTargetsReader && activeSummary) {
                targetLabel = "刷新当前话题";
                floatingBusy = readerLoading || readerFilterLoading;
                floatingFailed = Boolean(readerError);
                floatingResetKey = `home-reader-${activeSummary.id}`;
                handleFloatingRefresh = () => {
                  markManualRetryIntent();
                  void openTopic(activeSummary, {
                    onlyOp: onlyOpFilter,
                    summary: summaryFilter,
                    forceRefresh: true,
                    inPlace: true,
                  });
                };
              } else if (messagesTargetsReader && msgSummary) {
                targetLabel = "刷新当前话题";
                floatingBusy = msgReaderLoading || msgFilterLoading;
                floatingFailed = Boolean(msgReaderError);
                floatingResetKey = `msg-reader-${msgSummary.id}`;
                handleFloatingRefresh = () => {
                  markManualRetryIntent();
                  void openMessageTopic(msgSummary, {
                    onlyOp: msgOnlyOp,
                    summary: msgSummaryFilter,
                    forceRefresh: true,
                    inPlace: true,
                  });
                };
              } else if (currentTab === "DISCOVER") {
                targetLabel = "刷新热门话题";
                floatingBusy = discoverRefreshState.loading;
                floatingFailed = discoverRefreshState.failed;
                floatingResetKey = "discover";
                handleFloatingRefresh = () => {
                  markManualRetryIntent();
                  requestDiscoverManualRefresh();
                };
              } else if (currentTab === "MESSAGES") {
                targetLabel = "刷新消息列表";
                floatingBusy = messagesRefreshState.loading;
                floatingFailed = messagesRefreshState.failed;
                floatingResetKey = "messages";
                handleFloatingRefresh = () => {
                  markManualRetryIntent();
                  requestMessagesManualRefresh();
                };
              }

              return (
                <FloatingRefreshButton
                  containerRef={splitContainerRef}
                  edge={normalizeFloatingRefreshEdge(preferences.floatingRefreshEdge)}
                  yRatio={clampFloatingRefreshYRatio(preferences.floatingRefreshYRatio)}
                  refreshing={floatingBusy}
                  failed={floatingFailed}
                  resetKey={floatingResetKey}
                  targetLabel={targetLabel}
                  onRefresh={handleFloatingRefresh}
                  onPositionChange={(nextEdge, nextYRatio) => {
                    updatePreferences({
                      ...preferences,
                      floatingRefreshEdge: nextEdge,
                      floatingRefreshYRatio: nextYRatio,
                    });
                  }}
                />
              );
            })()}
          </div>
          </ChatWorkspace>
        </>
      )}

      {/* 被动过期温和提醒胶囊 */}
      {inMainApp &&
        loginNoticeUser != null &&
        !showAuthModal &&
        !guestPrompt &&
        !showQrLoginModal && (
        <div
          className="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2.5 rounded-full pl-4 pr-2 py-1.5 shadow-2xl"
          style={{
            backgroundColor: isDark ? "#1B202A" : "var(--card-surface)",
            border: "0.5px solid var(--hairline)",
          }}
        >
          <span className="text-[12.8px] font-medium" style={{ color: "var(--ink-primary)" }}>
            {suggestedLoginUser
              ? `站点未识别 @${loginNoticeUser} 的登录状态`
              : loginNoticeUser ? `@${loginNoticeUser} 登录已过期，当前为访客模式` : "登录已过期，当前为访客模式"}
          </span>
          <button
            type="button"
            onClick={() => {
              if (suggestedLoginUser) {
                requestGuestLogin("重新登录", `为 @${suggestedLoginUser} 选择登录方式`);
              } else {
                const prompt = buildExpiredSessionGuestPrompt(expiredUsername);
                requestGuestLogin(prompt.title, prompt.subtitle);
              }
            }}
            className="rounded-full px-3 py-1 text-[12px] font-semibold transition-opacity hover:opacity-90 active:opacity-80 cursor-pointer"
            style={{
              backgroundColor: "var(--publish-btn-bg)",
              color: "var(--publish-btn-fg)",
            }}
          >
            重新登录
          </button>
          <button
            type="button"
            aria-label="关闭登录提醒"
            onClick={() => {
              if (suggestedLoginUser) {
                setLoginHint("dismissed");
              } else {
                setExpiredUsername(null);
                clearExpiredNoticeInRust().catch(() => {});
              }
            }}
            className="lindo-interactive flex h-6 w-6 items-center justify-center rounded-full"
            style={{ color: "var(--ink-tertiary)" }}
          >
            <LinDoIcons.Close size={13.5} />
          </button>
        </div>
      )}

      {/* 游客受限操作引导弹窗 */}
      {community && !switchingBusy && (
        <CommunityPanel key={communityOwner} route={community} username={communityOwner}
          onClose={() => setCommunity(null)}
          onSaved={profile => setCurrentUser(user => user?.username === communityOwner && user
            ? { ...user, displayName: profile.displayName, userTitle: profile.title } : user)}
          onWeb={openCommunityWeb} />
      )}
      {guestPrompt && (
        <GuestLoginGuideModal
          title={guestPrompt.title}
          subtitle={guestPrompt.subtitle}
          dismissLabel={isAuthorized ? "稍后再说" : undefined}
          hasSavedAccounts={savedAccounts.length > 0}
          onPrimaryWebLogin={handlePrimaryWebLogin}
          onBrowserOneClickAuth={handleBrowserOneClickAuth}
          onOpenQrLogin={openQrLoginRedeem}
          onOpenSavedAccounts={savedAccounts.length > 0 ? openAccountManagement : undefined}
          onDismiss={() => {guestTarget.current=undefined; setGuestPrompt(null);}}
        />
      )}

      {/* 账号管理 / 切换账号 / 添加账号弹窗 */}
      {showAuthModal && (
        <AuthModal
          isAuthorized={isAuthorized}
          isDark={isDark}
          currentUser={currentUser}
          savedAccounts={savedAccounts}
          statusHint={authStatusHint}
          initialAdding={authModalStartAdding}
          onWebLogin={handlePrimaryWebLogin}
          onAddAccountWebLogin={handleAddAccountWebLogin}
          onBrowserOneClick={handleBrowserOneClickAuth}
          onOpenQrLogin={openQrLoginRedeem}
          onOpenQrGenerate={
            isAuthorized
              ? () => {
                  setQrLoginInitialMode("generate");
                  setShowQrLoginModal(true);
                }
              : undefined
          }
          onRequestGuestLogin={(title, subtitle) => requestGuestLogin(title, subtitle)}
          onSwitchAccount={handleSwitchSavedAccount}
          onRemoveAccount={async (uname) => {
            await removeSavedAccountInRust(uname);
            await syncFromRustState();
          }}
          onLogout={() => setShowLogoutConfirm(true)}
          onClose={() => {
            guestTarget.current = undefined;
            setAuthModalStartAdding(false);
            setShowAuthModal(false);
          }}
        />
      )}

      {/* 跨端登录二维码弹窗 */}
      {showQrLoginModal && (
        <QrLoginModal
          key={`${qrLoginInitialMode}-${isAuthorized}-${currentUser?.username}-${qrDeepLinkPrefill?.uri ?? ""}`}
          isAuthorized={isAuthorized}
          isDark={isDark}
          currentUser={currentUser}
          initialMode={qrLoginInitialMode}
          initialToken={qrDeepLinkPrefill?.uri}
          deepLinkUsername={qrDeepLinkPrefill?.username}
          onImported={async () => {
            setQrDeepLinkPrefill(null);
            void invoke("clear_pending_qr_deeplink").catch(() => {});
            if (browserAuthWatchdogRef.current) {
              clearTimeout(browserAuthWatchdogRef.current);
              browserAuthWatchdogRef.current = null;
            }
            await syncFromRustState();
          }}
          onClose={() => {
            guestTarget.current = undefined;
            setShowQrLoginModal(false);
            setQrLoginInitialMode(undefined);
            setQrDeepLinkPrefill(null);
            void invoke("clear_pending_qr_deeplink").catch(() => {});
          }}
        />
      )}

      {/* 关闭全部打开帖子确认对话框 */}
      {showCloseAllTabsConfirm && (
        <ConfirmDialog
          title="关闭全部已打开帖子？"
          detail={`部分已打开帖子存在未提交草稿（关闭标签不会删除草稿箱记录），确认关闭全部 ${openTopics.length} 篇帖子吗？`}
          confirmLabel="关闭全部"
          onCancel={() => setShowCloseAllTabsConfirm(false)}
          onConfirm={() => {
            setShowCloseAllTabsConfirm(false);
            performCloseAllOpenTopics();
          }}
        />
      )}

      {/* 退出当前账号确认对话框 */}
      {showLogoutConfirm && (
        <ConfirmDialog
          title="要退出当前账号吗？"
          confirmLabel="退出"
          destructive
          onCancel={() => setShowLogoutConfirm(false)}
          onConfirm={async () => {
            setShowLogoutConfirm(false);
            await logoutAccount(false);
            writeGuestChoice("welcome");
            guestTarget.current=undefined; setResumeAfterLogin(undefined);
            feedGenerationRef.current += 1;
            feedLoadedOnceRef.current = false;
            setFeedCollapsed(false);
            setHomeReaderCollapsed(true);
            setMsgReaderCollapsed(true);
            setProfileReaderCollapsed(true);
            homeReaderManuallyCollapsedRef.current = false;
            msgReaderManuallyCollapsedRef.current = false;
            baselineMaxTopicIdRef.current = 0;
            setBaselineMaxTopicId(0);
            setCustomTopUiOpen(false);
            setCustomTopAppliedRange(null);
            setProfileWorkbench(null);
            setProfileWorkbenchActivityFilter(undefined);
            setProfilePreviewDraft(null);
            setPendingFeed(createEmptyPendingFeedSnapshot());
            setIsGuestMode(false);
            setTopics([]);
            setActiveSummary(null);
            setActiveDetail(null);
            setMsgSummary(null);
            setMsgDetail(null);
            setNarrowShowingReader(false);
            setCurrentTab("HOME");
            await syncFromRustState();
          }}
        />
      )}

      {/* 全局搜索弹窗 */}
      {inMainApp && showGlobalSearch !== null && (
        <GlobalSearchModal
          key={isAuthorized ? "user:" + (currentUser?.username ?? "").toLowerCase() : "guest"}
          historyOwner={isAuthorized ? "user:" + (currentUser?.username ?? "").toLowerCase() : "guest"}
          readFloors={readFloors}
          visible={showGlobalSearch}
          categories={categories}
          keepOpenTopics={Boolean(preferences.keepOpenTopics)}
          lastVerifiedAtMs={lastVerifiedAtMs}
          onTriggerVerify={handleReactiveVerify}
          onSelectHit={(tid, title, floor, opts) => {
            // 搜索命中：开启增强阅读时先关闭搜索弹窗，再以增强阅读弹窗打开目标楼层。
            if (preferencesRef.current.enhanceReading === true) {
              setShowGlobalSearch(false);
              openEnhancedTopic(tid, title, floor ?? 0);
              return;
            }
            setHomeReaderHistory([]);
            openTopicById(tid, title, floor, false, false, { newTab: opts?.newTab });
          }}
          onInspectUser={(uname) => setInspectedUsername(uname)}
          onSelectTag={(tg) => {
            setSelectedTag(tg);
            setNarrowShowingReader(false);
            setCurrentTab("HOME");
          }}
          onClose={() => setShowGlobalSearch(false)}
        />
      )}

      {/* 创作工作台（发帖 / 回复 / 编辑统一居中圆角弹窗） */}
      {composerReq && renderComposerInstance()}

      {/* 公开用户名片 */}
      {inspectedUsername && (
        <PublicUserCardModal
          username={inspectedUsername}
          isAuthorized={isAuthorized}
          currentUsername={currentUser?.username}
          lastVerifiedAtMs={lastVerifiedAtMs}
          onTriggerVerify={handleReactiveVerify}
          onStartPm={(recipient) => {
            setPendingPmRecipient(recipient);
            setNarrowShowingReader(false);
            setCurrentTab("MESSAGES");
          }}
          onStartChat={inspectedUserHideChat ? undefined : handleStartDirectChat}
          onOpenTopic={(tid, title, floor) => {
            // 用户名片内打开话题：开启增强阅读时关闭名片并改用增强阅读弹窗。
            if (enhancedTopic || preferencesRef.current.enhanceReading === true) {
              setInspectedUsername(null);
              openEnhancedTopic(tid, title, floor ?? 0);
              return;
            }
            setHomeReaderHistory([]);
            openTopicById(tid, title, floor, false);
          }}
          onInspectUser={(uname) => setInspectedUsername(uname)}
          onInspectBadge={(b) => setInspectedBadge(b)}
          onOpenSiteBadges={() => setShowSiteBadgesModal(true)}
          onOpenInAppUrl={handleOpenInAppUrl}
          openExternalLinksInAppWindow={preferences.openExternalLinksInAppWindow === true}
          onRequestGuestLogin={(title, subtitle, target) => {
            setInspectedUsername(null);
            requestGuestLogin(title, subtitle, target);
          }}
          onNotify={(msg) => setGlobalNotice(msg)}
          onClose={() => setInspectedUsername(null)}
        />
      )}

      {/* 原生全站徽章墙（发现页直开，不再跳 WebView） */}
      {showSiteBadgesModal && (
        <SiteBadgesModal
          lastVerifiedAtMs={lastVerifiedAtMs}
          onTriggerVerify={handleReactiveVerify}
          onInspectBadge={(b) => setInspectedBadge(b)}
          onClose={() => setShowSiteBadgesModal(false)}
        />
      )}

      {/* 荣誉徽章详情弹窗 */}
      {inspectedBadge && (
        <BadgeDetailModal
          badge={inspectedBadge}
          isAuthorized={isAuthorized}
          currentUser={currentUser}
          onProfileUpdated={() => syncFromRustState()}
          onClose={() => setInspectedBadge(null)}
        />
      )}

      {update.showNotice && updateInfo && (
        <DesktopUpdateNotice version={updateInfo.latestVersion}
          onView={() => update.viewDetails(updateInfo)} onLater={update.dismissNotice} />
      )}

      {update.detailsOpen && updateInfo && (
        <DesktopUpdateModal
          info={updateInfo}
          installing={installingUpdate}
          progress={updateProgress}
          error={updateError}
          onStartInstall={handleStartInstallUpdate}
          onClose={closeUpdate}
        />
      )}

      {feature?.id === "beta" && createPortal(
        <BetaUpdateConfirmModal onCancel={()=>setFeature(undefined)}
          onConfirm={()=>{setFeature(undefined);void handleConfirmBetaUpdate();}} />,document.body)}
      {feature?.id === "diagnostics" && (
        <DiagnosticExportModal
          authorized={isAuthorized}
          user={currentUser?.username}
          version={updateInfo?.currentVersion}
          onChat={(channel) => {
            setFeature(undefined);
            openChat(channel);
          }}
          onClose={() => setFeature(undefined)}
        />
      )}
      {feature && feature.id !== "beta" && feature.id !== "diagnostics" && <FeatureFrame id={feature.id} title={feature.path} close={()=>setFeature(undefined)}>
        {feature.id === "network" && <NetworkRoutingSetting initiallyOpen mode={preferences.echRoutingMode}
          onSelect={echRoutingMode=>updatePreferences({...preferences,echRoutingMode})}/>}
        {feature.id === "appearance" && <VisualStyleChoices value={preferences.themeStyle}
          onSelect={themeStyle => updatePreferences({...preferences, themeStyle})} />}
        {feature.id === "shortcuts" && (
          <ShortcutGuide
            platform={platform === "macos" ? "macOS" : platform === "windows" ? "Windows" : "Linux"}
            keepOpenTopics={preferences.keepOpenTopics}
            mouseSideButtonToggleFeed={preferences.mouseSideButtonToggleFeed === true}
          />
        )}
      </FeatureFrame>}
      {betaModalInfo && (
        <DesktopUpdateModal
          info={betaModalInfo}
          isBeta
          installing={installingBetaUpdate}
          progress={updateProgress}
          error={betaUpdateError}
          onStartInstall={() => {
            void startBetaInstall(betaModalInfo);
          }}
          onClose={closeBetaUpdate}
        />
      )}

      {/* 帖子/回复进入社区人工审核确认弹窗 */}
      {pendingReviewNotice && (
        <ConfirmDialog
          title={pendingReviewNotice.action === "REPLY" ? "回复已提交审核" : "话题已提交审核"}
          detail={
            pendingReviewNotice.action === "REPLY"
              ? "你的回复已进入社区人工审核队列，审核通过后会自动公开发布（原草稿已自动清理）。可前往「我的 → 活动 → 待审核」查看进度。"
              : "你的话题已进入社区人工审核队列，审核通过后会自动公开发布，期间不会显示在帖子列表中（原草稿已自动清理）。可前往「我的 → 活动 → 待审核」查看进度。"
          }
          confirmLabel="查看待审核"
          cancelLabel="我知道了"
          onCancel={() => setPendingReviewNotice(null)}
          onConfirm={() => {
            setPendingReviewNotice(null);
            setNarrowShowingReader(false);
            setCurrentTab("PROFILE");
            setProfileWorkbench("activity");
            setProfileWorkbenchActivityFilter("pending");
            requestProfileWorkbenchActivity();
            setProfilePreviewDraft(null);
            setFeedCollapsed(false);
            setProfileReaderCollapsed(false);
          }}
        />
      )}

      {/* 增强阅读弹窗：key 中的 nonce 保证同一话题重复打开时重新加载，回调支持继续弹窗内跳转或回到原生阅读器 */}
      {enhancedTopic && (
        <EnhancedReadingModal
          key={`${enhancedTopic.topicId}:${enhancedTopic.nonce}`}
          topicId={enhancedTopic.topicId}
          readerRef={enhancedReaderRef}
          restore={enhancedTopic.restore}
          onBack={enhancedTopic.history.length ? goBackEnhancedTopic : undefined}
          initialPostNumber={enhancedTopic.targetPostNumber ?? null}
          rememberedFloor={
            preferences.rememberReadingFloor !== false
              ? (positions.get(enhancedTopic.topicId) ?? null)
              : null
          }
          onViewportFloor={rememberOpenFloor}
          fallbackTitle={enhancedTopic.title}
          currentUser={currentUser}
          isAuthorized={isAuthorized}
          categories={categories}
          onClose={() => setEnhancedTopic(null)}
          onOpenImageLightbox={handleOpenImageLightbox}
          onInspectUser={handleInspectUser}
          onOpenInAppUrl={handleOpenInAppUrl}
          onOpenEnhancedTopic={(tid, title, floor) =>
            openEnhancedTopic(tid, title, floor ?? 0)
          }
          onOpenNativeTopic={(tid, title, floor) => {
            setEnhancedTopic(null);
            openTopicById(tid, title, floor ?? undefined, false);
          }}
          onFloorSeen={handleFloorSeen}
          defaultImmersiveReader={preferences.defaultImmersiveReader}
          quickSilentBookmark={preferences.quickSilentBookmark}
          readerFontFamily={preferences.readerFontFamily}
          readerFontStep={preferences.readerFontStep}
          readerWidthMode={preferences.readerWidthMode}
          readerPaperMode={preferences.readerPaperMode}
          onUpdateReaderTypography={handleUpdateReaderTypography}
          isPinned={pinnedTopicIdSet.has(enhancedTopic.topicId)}
          onTogglePin={(meta, op) => togglePinTopic(
            { id: enhancedTopic.topicId, ...meta },
            { ...meta, opUsername: op.username || meta.opUsername || "", posts: [op] }
          )}
          onRequestGuestLogin={requestGuestLogin}
        />
      )}

      {/* 增强型多图大图灯箱 */}
      {lightboxState && (
        <ImageLightboxModal
          src={lightboxState.src}
          images={lightboxState.images}
          initialIndex={lightboxState.index ?? 0}
          onClose={() => setLightboxState(null)}
        />
      )}

      {/* 授权兑换或切换账号遮罩 */}
      {(authCompleting || switchingBusy) && (
        <div
          className="fixed inset-0 z-50 flex flex-col items-center justify-center"
          style={{ backgroundColor: "color-mix(in srgb, var(--canvas) 92%, transparent)" }}
        >
          <MascotIllustration pose="waiting" sizePx={64} className="mb-3" />
          <span className="text-[13.5px] font-medium" style={{ color: "var(--ink-primary)" }}>
            {switchingBusy ? "切换中" : "登录中"}
          </span>
        </div>
      )}

      <ReadingSyncVerifyPill
        inMainApp={inMainApp}
        isWideLayout={isWideLayout && !sidebarCollapsed}
        isMacos={isMacos}
        pillVisible={verification.pillVisible}
        cfAttentionNeeded={cfAttentionNeeded}
        cfAttentionDismissed={cfAttentionDismissed}
        composerOpen={Boolean(composerReq)}
        narrowShowingReader={narrowShowingReader}
        hasActiveSummary={Boolean(activeSummary)}
        authCompleting={authCompleting}
        switchingBusy={switchingBusy}
        siteWindowRescue={siteWindowRescue}
        rescueSwitching={rescueSwitching}
        globalNotice={globalNotice}
        onHidePill={() => dispatchVerification({ type: "hidePill" })}
        onTriggerVerify={(opts) => {
          void handleTriggerVerify(opts);
        }}
        onClearAttention={() => {
          dispatchVerification({ type: "attention", needed: false });
          setCfAttentionDismissed(false);
        }}
        onDirectRetry={() => {
          if (currentTab === "MESSAGES" && msgSummary) {
            void openMessageTopic(msgSummary, {
              floor: msgTargetFloor,
              inPlace: true,
              onlyOp: msgOnlyOp,
              summary: msgSummaryFilter,
              forceRefresh: true,
            });
            return;
          }
          if (activeSummary && (isWideLayout || narrowShowingReader)) {
            void openTopic(activeSummary, {
              floor: targetFloor,
              inPlace: true,
              onlyOp: onlyOpFilter,
              summary: summaryFilter,
              forceRefresh: true,
              trackVisit: false,
            });
          }
          if (homeFeedVisible || !activeSummary) {
            void loadFeed({ reason: "manual" });
          }
        }}
        onSetRescueSwitching={setRescueSwitching}
        onSetSiteWindowRescue={setSiteWindowRescue}
        onSetPreferences={setPreferences}
        onSetGlobalNotice={setGlobalNotice}
      />
    </div>
    </DesktopAppIconProvider>
    </UiVisualModeProvider>
  );
};
