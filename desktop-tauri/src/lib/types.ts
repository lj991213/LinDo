export type MainTab = "HOME" | "DISCOVER" | "MESSAGES" | "PROFILE";

export type DiscoverSectionId = "hot-topics" | "categories" | "tags" | "ecosystem";

export type FeedSort = "latest" | "top" | "new" | "unread" | "follow";
export type TopPeriod = "daily" | "weekly" | "monthly" | "quarterly" | "yearly" | "all";
export type CustomTopOrder = "likes" | "views" | "posts";

export interface CustomTopDateRange {
  after: string;
  before: string;
  order: CustomTopOrder;
}

export type ReaderFontFamily = "sans" | "serif" | "mono";
export type ReaderWidthMode = "narrow" | "standard" | "wide" | "full";
export type ReaderPaperMode = "theme" | "light" | "sepia" | "dark";

export type ProfileWorkbenchSection = "bookmarks" | "history" | "drafts" | "activity";

export interface UserProfile {
  userId: number;
  username: string;
  displayName: string;
  avatarTemplate: string;
  animatedAvatar?: string | null;
  trustLevel: number;
  canUseTemplates?: boolean;
  userTitle?: string | null;
  admin?: boolean;
  moderator?: boolean;
}

export interface SavedAccountEntry {
  profile: UserProfile;
  needsLogin: boolean;
}

export type EchRoutingModePref =
  | "smart_auto"
  | "system_default";

export type ThemeStylePref = "standard" | "lightweight";

export type FloatingRefreshEdge = "left" | "right";

export interface UserPreferences {
  appearance: "system" | "light" | "dark";
  themeOption: string;
  themeStyle?: ThemeStylePref;
  fontScale: number;
  splitFraction: number;
  compactFeed: boolean;
  defaultSearchExpanded: boolean;
  enableAnimations: boolean;
  showHomeMotto?: boolean;
  keepOpenTopics?: boolean;
  rememberReadingFloor?: boolean;
  autoOpenFirstTopic?: boolean;
  hideMascot?: boolean;
  expandFloorRepliesByDefault?: boolean;
  showExactPostTime?: boolean;
  compactAdjacentReplyQuote?: boolean;
  flatPostStreamLayout?: boolean;
  quickSilentBookmark?: boolean;
  showPostSignatures?: boolean;
  playAnimatedSignatures?: boolean;
  mouseSideButtonToggleFeed?: boolean;
  multiTabBrowserClickMode?: boolean;
  pendingFeedNewTopicsOnly?: boolean;
  enhanceReading?: boolean;
  readerFontFamily?: ReaderFontFamily;
  readerFontStep?: number;
  readerWidthMode?: ReaderWidthMode;
  readerPaperMode?: ReaderPaperMode;
  floatingRefreshButton?: boolean;
  showSidebarToggleButton?: boolean;
  showTopHeaderToggleButton?: boolean;
  floatingRefreshEdge?: FloatingRefreshEdge;
  floatingRefreshYRatio?: number;
  navOrder?: string[];
  discoverSectionOrder?: DiscoverSectionId[];
  echRoutingMode?: EchRoutingModePref | "smart_bypass" | "direct_only" | "ech_priority";
}

export interface LocalDraftRecord {
  key: string;
  action: "NEW_TOPIC" | "REPLY" | "EDIT";
  topicId?: number | null;
  postId?: number | null;
  replyToPostNumber?: number | null;
  categoryId?: number | null;
  title: string;
  raw: string;
  tags: string[];
  sequence: number;
  updatedAt: number;
}

export interface CloudDraftItem {
  draftKey: string;
  sequence: number;
  action: "NEW_TOPIC" | "REPLY" | "EDIT" | "PRIVATE_MESSAGE";
  topicId?: number | null;
  postId?: number | null;
  replyToPostNumber?: number | null;
  categoryId?: number | null;
  title: string;
  raw: string;
  tags: string[];
  recipients?: string;
  createdAt?: string;
}

export interface PinnedTopicRecord {
  topicId: number;
  title: string;
  slug?: string;
  categoryName?: string;
  categoryColorHex?: string;
  categoryRestricted?: boolean;
  tags?: string[];
  authorUsername?: string;
  authorAvatarTemplate?: string;
  pinnedAt: number;
}

export interface BootstrapState {
  currentUser?: UserProfile | null;
  expiredUsername?: string | null;
  unreadNotifications: number;
  savedAccounts: SavedAccountEntry[];
  preferences: UserPreferences;
  readFloors: Record<string, number>;
  drafts: Record<string, LocalDraftRecord>;
  pinnedTopics?: PinnedTopicRecord[];
}

export interface BootstrapPayload {
  recentBrowserLoginMs?: number;
  isAuthorized: boolean;
  state: BootstrapState;
  platform: "macos" | "windows" | "linux";
}

export interface SiteHttpDiag {
  responseSource?: "csrf" | "target" | "guest" | "local";
  targetDispatched?: boolean;
  sharedCsrf?: boolean;
  rateLimitReset?: string | null;
  waitSource?: "retry-after" | "rate-limit-reset" | "body";
  routeStart?: string;
  routeEnd?: string;
  cfRay?: string | null;
  cfMitigated?: string | null;
  retryAfter?: string | null;
  contentType?: string | null;
  requestId?: string | null;
  localCooldown?: boolean;
  isChallenge429?: boolean;
  paceWaitMs?: number;
  cooldownWaitMs?: number;
  retried?: boolean;
  silentCfRevalidated?: boolean;
  verifyAttempted?: boolean;
  verifyRound?: number | null;
  verifyCooldownMs?: number;
  ineffectiveClearance?: boolean;
  csrfRefreshed?: boolean;
  guestFallback?: boolean;
  bodyBytes?: number;
}

export interface EchDesktopSnapshot {
  supported: boolean;
  active: boolean;
  mode: string;
  listenPort: number;
  stickyIp: string;
  proxyOrVpnActive: boolean;
  tunActive: boolean;
  httpProxy: string;
  routeIface: string;
  vpnYielded: boolean;
  echHandshakeCount: number;
  lastEchAccepted: boolean;
  statusSubtitle: string;
  diagLine: string;
}

export interface ChallengeLoopHintEvent {
  visible: boolean;
  env: "fake_ip" | "tun" | "system_proxy" | "direct";
  echMode: string;
}

export interface DiagRuntimeSnapshot {
  startupLog?: string;
  os: string;
  arch: string;
  bridgeUa?: string;
  originReady: boolean;
  verifying: boolean;
  bootstrapChallenged: boolean;
  cfAttentionNotified: boolean;
  hasCookieT: boolean;
  hasForumSession: boolean;
  hasCfClearance: boolean;
  cfClearanceAgeSecs?: number | null;
  savedAccountsCount: number;
  rateLimitRemainMs: number;
  fgChallengeRemainMs: number;
  bgChallengeRemainMs: number;
  mediaCooldownRemainMs: number;
  challenge429Streak: number;
  chl429RecentCount?: number;
  lastPassAgeSecs?: number | null;
  verifyRound?: number;
  pendingConnectionRound?: number | null;
  verifyConsecutiveFailures?: number;
  verifyCooldownRemainMs?: number;
  verifyIneffectiveBreaker?: boolean;
  pacerRatePerSec?: number;
  sessionGeneration?: number;
  mediaCacheEntries: number;
  mediaCacheBytes: number;
  memoryDiag?: string | null;
  echState?: EchDesktopSnapshot;
  nativeDiagRing?: string[];
}

export interface SiteHttpResponse {
  status: number;
  body: string;
  isChallenge: boolean;
  isUnauthenticated: boolean;
  rateLimitedMs?: number | null;
  diag?: SiteHttpDiag | null;
}

export interface CategoryMeta {
  id: number;
  name: string;
  displayName: string;
  slug: string;
  colorHex: string;
  description: string;
  readRestricted: boolean;
  parentId?: number | null;
  parentSlug?: string | null;
  hasServerParent?: boolean;
  subLabel?: string | null;
  trustLevel?: number | null;
  icon?: string | null;
  canCreateTopic?: boolean;
  topicTemplate?: string;
  topicCount?: number;
}

export interface FlairInfo {
  url?: string | null;
  name?: string | null;
  bgColorHex?: string | null;
  fgColorHex?: string | null;
  groupId?: number | null;
}

export interface UserStatusInfo {
  description?: string | null;
  emoji?: string | null;
}

export interface GrantedBadge {
  id: number;
  name: string;
  description: string;
  longDescription?: string;
  badgeTypeId: number; // 1=金徽章, 2=银徽章, 3=铜徽章
  icon?: string | null;
  imageUrl?: string | null;
  slug?: string;
  grantCount?: number;
  allowTitle?: boolean;
  badgeGroupingId?: number;
  isFirstTimeGrant?: boolean;
  count?: number;
  grantedAt?: string;
  isEarned?: boolean;
}

export interface TopicPoster {
  userId: number;
  username: string;
  name?: string;
  avatarTemplate: string;
  animatedAvatar?: string | null;
  primaryGroupName?: string | null;
  flair?: FlairInfo | null;
}

export interface TopicSummary {
  id: number;
  title: string;
  slug: string;
  excerpt?: string;
  postsCount: number;
  replyCount: number;
  views: number;
  likeCount: number;
  highestPostNumber: number;
  lastReadPostNumber?: number;
  unreadPosts: number;
  unseen: boolean;
  pinned: boolean;
  closed: boolean;
  archived: boolean;
  bookmarked: boolean;
  hasAcceptedAnswer?: boolean;
  categoryId?: number;
  categoryName?: string;
  categoryColorHex?: string;
  tags: string[];
  createdAt: string;
  lastPostedAt: string;
  originalPoster: TopicPoster;
}

export interface PostReactionItem {
  id: string;
  count: number;
}

export interface PostBoostItem {
  id: number;
  username: string;
  displayName?: string;
  avatarTemplate: string;
  cooked: string;
  canDelete?: boolean;
}

export interface PostLinkCountItem {
  url: string;
  title: string;
  clicks: number;
  internal: boolean;
  reflection: boolean;
  topicId?: number;
  postNumber?: number;
}

export interface PostPollOption {
  id: string;
  html: string;
  votes: number;
}

export interface PostPollModel {
  name: string;
  type: "regular" | "multiple" | "number";
  status: "open" | "closed";
  results: "always" | "on_vote" | "on_close" | "staff_only";
  options: PostPollOption[];
  voters: number;
  min?: number;
  max?: number;
  title?: string;
  isPublic?: boolean;
  myVotes?: string[];
  /** 投票截止时间（ISO 字符串）。 */
  close?: string;
  /** 服务端下发的当前用户投票权限；false 时禁止投票。 */
  canVote?: boolean;
}

export interface PostRevisionDetail {
  postId: number;
  currentRevision: number;
  previousRevision?: number | null;
  nextRevision?: number | null;
  versionCount: number;
  username: string;
  displayName?: string;
  avatarTemplate: string;
  createdAt: string;
  editReason?: string | null;
  bodyChangesHtml?: string | null;
  titleChangesHtml?: string | null;
}

export interface ReactionUserEntry {
  username: string;
  name?: string;
  avatarTemplate: string;
}

export interface ReactionUserGroup {
  id: string;
  count: number;
  users: ReactionUserEntry[];
}

export interface PollVoterItem {
  username: string;
  name?: string;
  avatarTemplate: string;
}

export interface CommunitySearchUserHit {
  username: string;
  name?: string;
  avatarTemplate: string;
  trustLevel?: number;
}

export interface CommunitySearchTagHit {
  name: string;
  topicCount: number;
}

export interface CommunitySearchFilters {
  categorySlug?: string;
  tag?: string;
  author?: string;
  inTitle?: boolean;
  solved?: boolean;
  afterDays?: number;
}

export interface PostItemModel {
  id: number;
  topicId: number;
  postNumber: number;
  userId?: number;
  username: string;
  displayName: string;
  avatarTemplate: string;
  animatedAvatar?: string | null;
  primaryGroupName?: string | null;
  userTitle?: string | null;
  titleIsGroup?: boolean;
  trustLevel: number;
  isModerator: boolean;
  isGroupModerator?: boolean;
  isAdmin: boolean;
  flair?: FlairInfo | null;
  userStatus?: UserStatusInfo | null;
  iosDeviceName?: string | null;
  isTodayBirthday?: boolean;
  isTodayCakeday?: boolean;
  badgesGranted?: GrantedBadge[];
  authorBadges?: GrantedBadge[];
  createdAt: string;
  cookedHtml: string;
  raw?: string;
  replyCount: number;
  replyToPostNumber?: number | null;
  replyToUsername?: string | null;
  replyToDisplayName?: string | null;
  replyToAvatarTemplate?: string | null;
  likeCount: number;
  liked: boolean;
  isRead?: boolean;
  currentUserReaction?: string | null;
  reactions: PostReactionItem[];
  boosts: PostBoostItem[];
  linkCounts?: PostLinkCountItem[];
  canBoost?: boolean;
  hasBoostsField?: boolean;
  hasCanBoostField?: boolean;
  polls: PostPollModel[];
  bookmarked: boolean;
  bookmarkId?: number | null;
  bookmarkName?: string | null;
  bookmarkReminderAt?: string | null;
  version?: number;
  updatedAt?: string | null;
  canViewEditHistory?: boolean;
  editReason?: string | null;
  canEdit: boolean;
  canDelete: boolean;
  yours?: boolean;
  canLike?: boolean;
  isSmallAction?: boolean;
  actionCode?: string | null;
  isDeletedTombstone?: boolean;
  acceptedAnswer: boolean;
  canAcceptAnswer: boolean;
  userSignature?: string | null;
}

export interface TopicMapParticipant {
  id: number;
  username: string;
  name: string;
  avatarUrl: string;
  avatarTemplate?: string;
  animatedAvatar?: string | null;
  primaryGroupName?: string | null;
  flair?: FlairInfo | null;
  postCount: number;
}

export interface TopicMapLink {
  url: string;
  title: string;
  domain: string;
  clicks: number;
  internal: boolean;
  attachment: boolean;
}

export interface TopicMapInfo {
  createdAt: string;
  lastPostedAt: string;
  participantCount: number;
  participants: TopicMapParticipant[];
  links: TopicMapLink[];
}

export interface TopicDetailModel {
  id: number;
  title: string;
  archetype?: string;
  categoryId?: number;
  categoryName?: string;
  categoryColorHex?: string;
  tags: string[];
  views: number;
  postsCount: number;
  likeCount: number;
  bookmarked: boolean;
  bookmarkId?: number | null;
  bookmarkName?: string | null;
  bookmarkReminderAt?: string | null;
  bookmarkableId?: number | null;
  bookmarkableType?: "Post" | "Topic" | null;
  closed: boolean;
  archived: boolean;
  notificationLevel: number;
  acceptedAnswerPostNumber?: number | null;
  highestPostNumber?: number | null;
  lastReadPostNumber?: number | null;
  opUsername: string;
  lastPosterUsername?: string;
  opDisplayName?: string;
  opAvatarTemplate?: string;
  opAnimatedAvatar?: string | null;
  streamIds: number[];
  posts: PostItemModel[];
  suggestedTopics?: TopicSummary[];
  allowedUsers?: TopicPoster[];
  canInviteTo?: boolean;
  canRemoveAllowedUsers?: boolean;
  canEditTopic?: boolean;
  hasSummary: boolean;
  summarizable?: boolean;
  replyCost?: number;
  viewerParticipated?: boolean;
  participantUsernames?: string[];
  topicMap?: TopicMapInfo;
}

export interface ConnectMetricItem {
  label: string;
  currentValue: number;
  targetValue: number;
  displayCurrent: string;
  displayTarget: string;
  isMet: boolean;
  progress: number;
  kind?: "ring" | "bar" | "quota" | "status" | "stat";
  sublabel?: string;
}

export interface ConnectTrustLevelReport {
  title: string;
  subtitle: string;
  statusBadgeText: string;
  isQualified: boolean;
  timePeriodDays: number;
  metrics: ConnectMetricItem[];
  isLiveConnectData: boolean;
  footerSummary?: string;
}

export interface NotificationItem {
  id: number;
  notificationType: number;
  read: boolean;
  createdAt: string;
  topicId?: number;
  postNumber?: number;
  originalPostId?: number;
  slug?: string;
  title: string;
  actorUsername: string;
  actorAvatarTemplate?: string;
  excerpt?: string;
  count?: number;
  reactionIcon?: string;
  isConsolidatedReplies?: boolean;
  badgeId?: number;
  badgeName?: string;
  chatChannelId?: number;
  chatChannelTitle?: string;
  groupName?: string;
  customActionLabel?: string;
}

export interface TagChoiceOption {
  name: string;
  id?: number | null;
  count: number;
  disabled?: boolean;
  reason?: string | null;
}

export interface TagChoiceResult {
  options: TagChoiceOption[];
  requiredGroup?: string | null;
  forbiddenMessage?: string | null;
  canCreateTag?: boolean;
}

export interface MentionUserCandidate {
  username: string;
  name?: string;
  avatarTemplate: string;
  isGroup?: boolean;
}

export interface PendingPostItem {
  id: number;
  title: string;
  rawText: string;
  categoryId?: number | null;
  topicId?: number | null;
  topicUrl?: string | null;
  username: string;
  createdAt: string;
}

export interface FollowUserEntry {
  username: string;
  displayName: string;
  avatarTemplate: string;
  animatedAvatar?: string | null;
  bio?: string;
  trustLevel?: number;
  title?: string;
  isFollowing: boolean;
}

export interface CustomEmojiItem {
  name: string;
  url: string;
  group: string;
}

export interface UserAccountPreferencesSnapshot {
  options?: import("./communityTools").Options;
  canEditBio?: boolean;
  username: string;
  displayName: string;
  email: string;
  bioRaw: string;
  title: string;
  location: string;
  website: string;
  trustLevel: number;
  createdAtText: string;
  twoFactorEnabled?: boolean | null;
  hideProfileAndPresence: boolean;
  allowPrivateMessages: boolean;
  activeDeviceCount?: number | null;
  associatedAccounts?: string[];
  availableTitles: string[];
}

export interface PublicUserProfile {
  id: number;
  username: string;
  displayName: string;
  avatarTemplate: string;
  animatedAvatar?: string | null;
  trustLevel: number;
  title: string;
  bioExcerptHtml: string;
  primaryGroupName?: string | null;
  admin: boolean;
  moderator: boolean;
  flair?: FlairInfo | null;
  status?: UserStatusInfo | null;
  createdAtText: string;
  lastSeenText: string;
  location: string;
  websiteName: string;
  websiteUrl: string;
  solvedCount: number;
  daysVisited: number;
  timeReadSeconds: number;
  topicsEntered: number;
  postsReadCount: number;
  likesReceived: number;
  likesGiven: number;
  topicCount: number;
  postCount: number;
  badgeCount: number;
  badges: GrantedBadge[];
  canFollow: boolean;
  canChatUser?: boolean;
  isFollowedHint?: boolean;
}

export interface UserActivityItem {
  id: number;
  topicId: number;
  postNumber: number;
  title: string;
  excerpt: string;
  actionType: number;
  createdAt: string;
  categoryId?: number;
  categoryName?: string;
  categoryColorHex?: string;
}

export interface ClearLocalCachesResult {
  freedBytes: number;
  clearedEntries: number;
}

export interface ComposerLaunchRequest {
  action: "NEW_TOPIC" | "REPLY" | "EDIT";
  topicId?: number;
  topicTitle?: string;
  postId?: number;
  postNumber?: number;
  replyToPostNumber?: number;
  replyToUsername?: string;
  replyToDisplayName?: string;
  replyToAvatarTemplate?: string;
  replyToAnimatedAvatar?: string | null;
  replyToSnippet?: string;
  replyToThumbnail?: string;
  initialCategoryId?: number;
  initialTitle?: string;
  initialRaw?: string;
  replyQuote?: string;
  initialTags?: string[];
  draftKeyOverride?: string;
  replyCost?: number;
  isLotteryTopic?: boolean;
  hasParticipated?: boolean;
}

export interface DesktopUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  arch: string;
  zipUrl: string;
  dmgUrl: string;
  sha256: string;
  updatedAt: string;
  notes: string[];
}

export interface UpdateProgressPayload {
  stage: "downloading" | "verifying" | "installing" | "restarting" | "done";
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  message: string;
}

export interface LocalHistoryItem {
  topicId: number;
  title: string;
  categoryId?: number;
  categoryName?: string;
  categoryColorHex?: string;
  authorUsername: string;
  authorName?: string;
  authorAvatar: string;
  replyCount: number;
  views: number;
  visitedAt: string;
}
