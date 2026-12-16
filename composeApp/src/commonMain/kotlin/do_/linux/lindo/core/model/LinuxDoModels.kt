package do_.linux.lindo.core.model

import androidx.compose.runtime.Immutable
import do_.linux.lindo.core.copy.DiscourseNotificationKind
import do_.linux.lindo.core.copy.DiscourseTrustLevel
import do_.linux.lindo.core.copy.DiscourseUserActionKind
import do_.linux.lindo.core.copy.LinDoCommonCopy
import do_.linux.lindo.core.copy.LinDoNetworkCopy
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Discourse 徽章等级：1=金徽章, 2=银徽章, 3=铜徽章
 */
enum class BadgeType(val id: Int, val labelZh: String) {
    GOLD(1, LinDoNetworkCopy.BADGE_GOLD.text),
    SILVER(2, LinDoNetworkCopy.BADGE_SILVER.text),
    BRONZE(3, LinDoNetworkCopy.BADGE_BRONZE.text);

    companion object {
        fun fromId(id: Int): BadgeType = entries.firstOrNull { it.id == id } ?: BRONZE
    }
}

/**
 * 帖子头部或个人中心展示的徽章定义
 */
@Immutable
@Serializable
data class GrantedBadge(
    val id: Int,
    val name: String,
    val description: String = "",
    @SerialName("long_description") val longDescription: String = "",
    @SerialName("badge_type_id") val badgeTypeId: Int = 3,
    val icon: String? = null,
    @SerialName("image_url") val imageUrl: String? = null,
    val slug: String = "",
    @SerialName("grant_count") val grantCount: Int = 0,
    val allowTitle: Boolean = false,
    @SerialName("badge_grouping_id") val badgeGroupingId: Int = 0,
    val badgeGroupingName: String = "",
    val isFirstTimeGrant: Boolean = false,
    val count: Int = 1,
    val grantedAtText: String = "",
    val isEarned: Boolean = false,
    val topicId: Int = 0,
    val topicTitle: String = "",
    val postNumber: Int = 0
) {
    val badgeType: BadgeType get() = BadgeType.fromId(badgeTypeId)

    val plainDescription: String
        get() = sanitizeBadgeHtmlText(description).ifEmpty { name }

    val plainLongDescription: String
        get() = sanitizeBadgeHtmlText(longDescription)
}

internal fun sanitizeBadgeHtmlText(raw: String): String {
    if (raw.isBlank()) return ""
    val unescaped = if ('&' in raw) {
        runCatching { org.jsoup.parser.Parser.unescapeEntities(raw, false) }.getOrDefault(raw)
    } else {
        raw
    }
    return decodeDiscourseHtmlSnippet(unescaped)
        .replace(Regex("<[a-zA-Z/][^>]*$"), " ")
        .replace(Regex("\\s+"), " ")
        .trim()
}

/**
 * 统一将 Discourse 返回的 HTML 片段（如 `bio_excerpt`、`fancy_title`、`excerpt`、徽章描述等）
 * 安全转换为纯文本：保留行内表情语义、正确处理换行标签，并解码全部命名及十/十六进制 HTML 实体。
 */
fun decodeDiscourseHtmlSnippet(raw: String, preserveLineBreaks: Boolean = false): String {
    if (raw.isBlank()) return ""
    if ('<' !in raw && '&' !in raw) {
        return if (preserveLineBreaks) raw.trim() else raw.replace(Regex("\\s+"), " ").trim()
    }
    return runCatching {
        val doc = org.jsoup.Jsoup.parseBodyFragment(raw)
        doc.outputSettings().prettyPrint(false)
        doc.select("img").forEach { img ->
            val alt = img.attr("alt").trim().ifEmpty { img.attr("title").trim() }
            val isEmoji = img.hasClass("emoji") || (alt.startsWith(":") && alt.endsWith(":"))
            if (isEmoji && alt.isNotEmpty()) {
                val resolved = if (alt.startsWith(":") && alt.endsWith(":")) {
                    do_.linux.lindo.core.site.LinuxDoEmojiCatalog.shortcodeToUnicode(alt) ?: alt
                } else {
                    alt
                }
                img.replaceWith(org.jsoup.nodes.TextNode(resolved))
            } else {
                img.remove()
            }
        }
        val sep = if (preserveLineBreaks) "\n" else " "
        doc.select("br").forEach { it.replaceWith(org.jsoup.nodes.TextNode(sep)) }
        doc.select("p, div, li, blockquote, h1, h2, h3, h4, h5, h6, tr").forEach { el ->
            if (el.nextSibling() != null) el.append(sep)
        }
        val text = doc.body().wholeText()
        if (preserveLineBreaks) {
            text
                .replace("\r\n", "\n")
                .lines()
                .joinToString("\n") { it.replace(Regex("[ \\t\\x0B\\f]+"), " ").trim() }
                .replace(Regex("\n{3,}"), "\n\n")
                .trim()
        } else {
            text.replace(Regex("\\s+"), " ").trim()
        }
    }.getOrElse {
        org.jsoup.parser.Parser.unescapeEntities(raw.replace(Regex("<[^>]+>"), " "), false)
            .replace(Regex("\\s+"), " ")
            .trim()
    }
}

/**
 * 用户身份角标 (Flair)
 */
@Immutable
@Serializable
data class FlairInfo(
    val url: String? = null,
    val name: String? = null,
    val bgColorHex: String? = null,
    val fgColorHex: String? = null,
    val groupId: Int? = null
) {
    val hasFlair: Boolean get() = !url.isNullOrBlank()
}

/**
 * 用户自定义状态
 */
@Immutable
@Serializable
data class UserStatus(
    val description: String? = null,
    val emoji: String? = null
)

/**
 * 话题列表中的用户信息（含静态头像模板 + 动画头像原件 + Flair）
 */
@Immutable
@Serializable
data class TopicUser(
    val id: Int,
    val username: String,
    val name: String? = null,
    @SerialName("avatar_template") val avatarTemplate: String = "",
    @SerialName("animated_avatar") val animatedAvatar: String? = null,
    @SerialName("primary_group_name") val primaryGroupName: String? = null,
    @SerialName("flair_name") val flairName: String? = null,
    @SerialName("flair_url") val flairUrl: String? = null,
    @SerialName("flair_bg_color") val flairBgColor: String? = null,
    @SerialName("flair_color") val flairColor: String? = null,
    @SerialName("flair_group_id") val flairGroupId: Int? = null,
    @SerialName("trust_level") val trustLevel: Int? = null,
    val admin: Boolean = false,
    val moderator: Boolean = false
) {
    val flair: FlairInfo
        get() = FlairInfo(
            url = flairUrl,
            name = flairName,
            bgColorHex = flairBgColor,
            fgColorHex = flairColor,
            groupId = flairGroupId
        )
}

/**
 * 话题摘要卡片数据
 */
@Immutable
@Serializable
data class TopicSummary(
    val id: Int,
    val title: String,
    @SerialName("fancy_title") val fancyTitle: String = "",
    val slug: String = "",
    @SerialName("posts_count") val postsCount: Int = 1,
    @SerialName("highest_post_number") val highestPostNumber: Int = postsCount,
    @SerialName("reply_count") val replyCount: Int = 0,
    val views: Int = 0,
    @SerialName("like_count") val likeCount: Int = 0,
    @SerialName("category_id") val categoryId: Int = 1,
    val categoryName: String = LinDoNetworkCopy.DEFAULT_REGULAR_TOPIC_CATEGORY.text,
    val categoryColorHex: String = "0088CC",
    val tags: List<String> = emptyList(),
    val excerpt: String? = null,
    val pinned: Boolean = false,
    val closed: Boolean = false,
    val archived: Boolean = false,
    val unseen: Boolean = false,
    val unreadPosts: Int = 0,
    val hasAcceptedAnswer: Boolean = false,
    val lastPostedAt: String = LinDoCommonCopy.ONE_MINUTE.text,
    val createdAtIso: String = "",
    val lastPostedAtIso: String = "",
    val originalPoster: TopicUser,
    val participantAvatars: List<TopicUser> = emptyList()
)

/**
 * Discourse Reactions 插件单个表情统计项（如 `heart` ❤️, `+1` 👍, `confetti_ball` 🎉, `fire` 🔥, `laughing` 😂, `clap` 👏, `hugs` 🤗）
 */
@Immutable
@Serializable
data class PostReactionItem(
    val id: String,
    val emoji: String,
    val count: Int
)

/**
 * Discourse Boosts (`discourse-boosts` / 小火箭助力弹幕) 单条助力气泡
 * 对应 `POST /discourse-boosts/posts/{postId}/boosts` 与 `post.boosts` 数组
 */
@Immutable
@Serializable
data class PostBoostItem(
    val id: Long,
    val cookedHtml: String,
    val plainText: String = "",
    val userId: Int = 0,
    val username: String = "",
    val displayName: String? = null,
    val avatarTemplate: String = "",
    val canDelete: Boolean = false,
    val canFlag: Boolean = false
) {
    internal fun isBy(accountId: Int?, accountUsername: String?): Boolean {
        if (accountId != null && accountId > 0 && userId > 0) return userId == accountId
        return !accountUsername.isNullOrBlank() && username.equals(accountUsername, ignoreCase = true)
    }
}

/**
 * 对齐官方 `DiscourseBoosts::Boost` (`MAX_VISIBLE_LENGTH = 16`, `MAX_EMOJI = 5`) 字数与表情统计：
 * - 每个 `:shortcode:` 自定义表情与每个 Unicode Emoji 簇均计为 1 个可见字符 + 1 个表情；
 * - 常规字符按 Unicode 字素簇（Grapheme Cluster）逐个计为 1 个可见字符。
 */
data class BoostInputStats(
    val visibleLength: Int,
    val emojiCount: Int,
    val maxVisibleLength: Int = MAX_BOOST_VISIBLE_LENGTH,
    val maxEmojiCount: Int = MAX_BOOST_EMOJI_COUNT
) {
    val canAddEmoji: Boolean
        get() = visibleLength + 1 <= maxVisibleLength && emojiCount < maxEmojiCount

    val isWithinLimit: Boolean
        get() = visibleLength <= maxVisibleLength && emojiCount <= maxEmojiCount

    val canSubmit: Boolean
        get() = visibleLength in 1..maxVisibleLength && emojiCount <= maxEmojiCount

    val isEmpty: Boolean
        get() = visibleLength == 0

    val exceedsLength: Boolean
        get() = visibleLength > maxVisibleLength

    val exceedsEmojiLimit: Boolean
        get() = emojiCount > maxEmojiCount

    val isValid: Boolean
        get() = canSubmit

    companion object {
        const val MAX_BOOST_VISIBLE_LENGTH = 16
        const val MAX_BOOST_EMOJI_COUNT = 5
        private val shortcodeRegex = Regex("(?<![a-zA-Z0-9:]):[a-zA-Z0-9_+-]{2,36}(?::t\\d)?:(?![a-zA-Z0-9:])")

        fun compute(raw: String): BoostInputStats {
            val trimmed = raw.trim()
            if (trimmed.isEmpty()) return BoostInputStats(0, 0)
            var shortcodeEmojiCount = 0
            val replaced = shortcodeRegex.replace(trimmed) {
                shortcodeEmojiCount++
                "\uFFFC"
            }
            val iterator = java.text.BreakIterator.getCharacterInstance()
            iterator.setText(replaced)
            var clusterCount = 0
            var unicodeEmojiCount = 0
            var start = iterator.first()
            var end = iterator.next()
            while (end != java.text.BreakIterator.DONE) {
                val cluster = replaced.substring(start, end)
                clusterCount++
                if (cluster != "\uFFFC" && isUnicodeEmojiCluster(cluster)) {
                    unicodeEmojiCount++
                }
                start = end
                end = iterator.next()
            }
            return BoostInputStats(
                visibleLength = clusterCount,
                emojiCount = shortcodeEmojiCount + unicodeEmojiCount
            )
        }

        private fun isUnicodeEmojiCluster(cluster: String): Boolean {
            var idx = 0
            while (idx < cluster.length) {
                val cp = cluster.codePointAt(idx)
                if (cp in 0x1F000..0x1FAFF ||
                    cp in 0x2600..0x27BF ||
                    cp in 0x2300..0x23FF ||
                    cp == 0x2B50 ||
                    cp == 0x2764 ||
                    cp == 0xFE0F
                ) {
                    return true
                }
                idx += Character.charCount(cp)
            }
            return false
        }
    }
}

@Immutable
@Serializable
data class PostLinkCountItem(
    val url: String,
    val title: String = "",
    val clicks: Int = 0,
    val internal: Boolean = false,
    val reflection: Boolean = false
)

@Immutable
@Serializable
data class PostRevisionDetail(
    val postId: Int,
    val currentRevision: Int,
    val previousRevision: Int? = null,
    val nextRevision: Int? = null,
    val versionCount: Int = 1,
    val username: String = "",
    val displayName: String? = null,
    val avatarTemplate: String = "",
    val createdAtText: String = "",
    val editReason: String? = null,
    val bodyChangesHtml: String? = null,
    val titleChangesHtml: String? = null
)

@Immutable
@Serializable
data class ReactionUserEntry(
    val username: String,
    val displayName: String? = null,
    val avatarTemplate: String = ""
)

@Immutable
@Serializable
data class ReactionUserGroup(
    val id: String,
    val count: Int,
    val users: List<ReactionUserEntry> = emptyList()
)

@Immutable
@Serializable
data class PollVoterEntry(
    val username: String,
    val displayName: String? = null,
    val avatarTemplate: String = ""
)

/**
 * 话题详情中的单层楼 (Post)
 */
@Immutable
@Serializable
data class PostItemModel(
    val id: Int,
    @SerialName("post_number") val postNumber: Int,
    val userId: Int,
    val username: String,
    val displayName: String? = null,
    val avatarTemplate: String = "",
    val animatedAvatar: String? = null,
    val primaryGroupName: String? = null,
    val userTitle: String? = null,
    val titleIsGroup: Boolean = false,
    val trustLevel: Int? = null,
    val admin: Boolean = false,
    val moderator: Boolean = false,
    val groupModerator: Boolean = false,
    val isTopicOwner: Boolean = false,
    val flair: FlairInfo = FlairInfo(),
    val userStatus: UserStatus? = null,
    val iosDeviceName: String? = null,
    val isTodayBirthday: Boolean = false,
    val isTodayCakeday: Boolean = false,
    val badgesGranted: List<GrantedBadge> = emptyList(),
    val authorBadges: List<GrantedBadge> = emptyList(),
    val cookedHtml: String = "",
    val createdAtText: String = "",
    val replyToPostNumber: Int? = null,
    val replyToUsername: String? = null,
    val replyToDisplayName: String? = null,
    val replyToAvatarTemplate: String? = null,
    val likeCount: Int = 0,
    val replyCount: Int = 0,
    val readsCount: Int = 0,
    val likedByMe: Boolean = false,
    val isRead: Boolean = false,
    val myReactionId: String? = null,
    val reactions: List<PostReactionItem> = emptyList(),
    val boosts: List<PostBoostItem> = emptyList(),
    val canBoost: Boolean = true,
    val bookmarkedByMe: Boolean = false,
    val isSmallAction: Boolean = false,
    val actionCode: String? = null,
    val canEdit: Boolean = true,
    val canDelete: Boolean = false,
    val yours: Boolean = false,
    val canLike: Boolean = true,
    val raw: String? = null,
    val topicId: Int = 0,
    val version: Int = 1,
    val updatedAtIso: String? = null,
    val editReason: String? = null,
    val canViewEditHistory: Boolean = false,
    val linkCounts: List<PostLinkCountItem> = emptyList(),
    val bookmarkId: Int? = null,
    val bookmarkName: String? = null,
    val bookmarkReminderAt: String? = null,
    val acceptedAnswer: Boolean = false,
    val canAcceptAnswer: Boolean = false,
    val createdAtIso: String? = null,
    val userSignature: String? = null
)

@Immutable
@Serializable
data class TopicMapParticipant(
    val userId: Int,
    val username: String,
    val displayName: String = "",
    val avatarUrl: String = "",
    val postCount: Int = 1
)

@Immutable
@Serializable
data class TopicMapLink(
    val url: String,
    val title: String = "",
    val domain: String = "",
    val clicks: Int = 0,
    val isInternal: Boolean = false,
    val isAttachment: Boolean = false
)

@Immutable
@Serializable
data class TopicMapInfo(
    val createdAt: String = "",
    val lastPostedAt: String = "",
    val participantCount: Int = 0,
    val participants: List<TopicMapParticipant> = emptyList(),
    val links: List<TopicMapLink> = emptyList()
)

/**
 * 完整话题详情模型
 */
@Immutable
@Serializable
data class TopicDetailModel(
    val id: Int,
    val title: String,
    val categoryName: String,
    val categoryColorHex: String = "0088CC",
    val tags: List<String> = emptyList(),
    val views: Int = 0,
    val likeCount: Int = 0,
    val postsCount: Int = 1,
    val bookmarked: Boolean = false,
    val bookmarkId: Int? = null,
    val bookmarkName: String? = null,
    val bookmarkReminderAt: String? = null,
    val replyCostHint: String? = null,
    val minWordCountRule: Int? = null,
    val posts: List<PostItemModel> = emptyList(),
    val streamIds: List<Int> = emptyList(),
    val loadError: String? = null,
    val loadErrorIsChallenge429: Boolean = false,
    val originalPosterUsername: String? = null,
    val originalPosterDisplayName: String? = null,
    val originalPosterAvatarTemplate: String? = null,
    val originalPosterAnimatedAvatar: String? = null,
    val highestPostNumber: Int? = null,
    val lastReadPostNumber: Int? = null,
    val notificationLevel: Int = 1,
    val unavailable: Boolean = false,
    val closed: Boolean = false,
    val archived: Boolean = false,
    val canEditTopic: Boolean = false,
    val categoryId: Int = 4,
    val hasSummary: Boolean = false,
    val archetype: String = "regular",
    val suggestedTopics: List<TopicSummary> = emptyList(),
    val allowedUsers: List<TopicUser> = emptyList(),
    val canInviteTo: Boolean = false,
    val canRemoveAllowedUsers: Boolean = false,
    val acceptedAnswerPostNumber: Int? = null,
    val hasAcceptedAnswer: Boolean = false,
    val lastPosterUsername: String? = null,
    val replyCost: Int = 0,
    val viewerParticipated: Boolean = false,
    val topicMap: TopicMapInfo? = null
)

/**
 * 线上个人资料与全量社区统计摘要（来自 `/session/current.json` + `/u/{username}.json` + `/u/{username}/summary.json`）
 */
@Serializable
data class UserFullProfileSummary(
    val id: Int = 0,
    val username: String,
    val displayName: String,
    val avatarTemplate: String = "",
    val animatedAvatar: String? = null,
    val trustLevel: Int? = null,
    val title: String = "",
    val bioExcerpt: String = "",
    val primaryGroupName: String? = null,
    val admin: Boolean = false,
    val moderator: Boolean = false,
    val createdAtText: String = "",
    val daysVisited: Int = 0,
    // Null means the server did not supply this value, never a fabricated zero.
    val reportedDaysVisited: Int? = null,
    val communityScore: Long? = null,
    val timeReadSeconds: Int = 0,
    val recentTimeReadSeconds: Int = 0,
    val topicsEntered: Int = 0,
    val postsReadCount: Int = 0,
    val likesGiven: Int = 0,
    val likesReceived: Int = 0,
    val topicCount: Int = 0,
    val postCount: Int = 0,
    val badgeCount: Int = 0,
    val unreadNotifications: Int = 0,
    val lastSeenText: String = "",
    val location: String = "",
    val websiteName: String = "",
    val websiteUrl: String = "",
    val statusText: String = "",
    val solvedCount: Int = 0,
    val badges: List<GrantedBadge> = emptyList(),
    val flair: FlairInfo = FlairInfo(),
    val statusEmoji: String? = null,
    val canChatUser: Boolean = true
) {
    val trustLevelName: String
        get() = trustLevel?.let { DiscourseTrustLevel.displayLabel(it) } ?: ""
}

/**
 * 用户通知条目（来自 `/notifications.json`）
 */
@Serializable
data class UserNotificationItem(
    val id: Int,
    val notificationType: Int,
    val read: Boolean,
    val createdAtText: String,
    val topicId: Int = 0,
    val postNumber: Int = 1,
    val originalPostId: Int = 0,
    val slug: String = "",
    val title: String,
    val actingUsername: String = "",
    val actingAvatarTemplate: String? = null,
    val actingPrimaryGroupName: String? = null,
    val actingAnimatedAvatar: String? = null,
    val actingFlair: FlairInfo = FlairInfo(),
    val excerpt: String = "",
    val count: Int = 0,
    val reactionIcon: String = "",
    val badgeId: Int = 0,
    val badgeName: String = "",
    val chatChannelId: Int = 0,
    val groupName: String = "",
    val customActionLabel: String = ""
) {
    val kind: DiscourseNotificationKind
        get() = DiscourseNotificationKind.fromCode(notificationType)

    val isGroupedReply: Boolean get() = kind.supportsConsolidatedCount && count > 1

    val actorUsername: String?
        get() = actingUsername.substringBefore("、").trim()
            .takeIf {
                it.isNotEmpty() &&
                    it != LinDoCommonCopy.SYSTEM_ACTOR.text &&
                    !CONSOLIDATED_NOTIFICATION_ACTOR_REGEX.matches(it)
            }

    val typeLabel: String
        get() = kind.formatTypeLabel(
            count = count,
            hasActorUsername = actorUsername != null,
            postNumber = postNumber,
            topicId = topicId,
            chatChannelId = chatChannelId,
            reactionIcon = reactionIcon,
            groupName = groupName,
            customActionLabel = customActionLabel
        )

    companion object {
        internal val CONSOLIDATED_NOTIFICATION_ACTOR_REGEX = Regex(
            """^\d+\s*(?:个|条|位|次)?\s*(?:新)?(?:回复|消息|用户|人|发言|赞|replies|users|messages|notifications).*$""",
            RegexOption.IGNORE_CASE
        )
    }
}

/**
 * 用户个人动态 / 回复 / 书签条目（来自 `/user_actions.json` 或 `/u/{username}/bookmarks.json`）
 */
@Serializable
data class UserActivityItem(
    val id: Int,
    val topicId: Int,
    val postNumber: Int = 1,
    val title: String,
    val excerpt: String = "",
    val createdAtText: String = "",
    val categoryName: String = LinDoNetworkCopy.DEFAULT_TECH_CATEGORY.text,
    val actionType: Int = DiscourseUserActionKind.REPLY.code,
    val bookmarkName: String? = null,
    val bookmarkReminderAt: String? = null,
    val bookmarkableId: Int? = null,
    val bookmarkableType: String? = null
) {
    val actionLabel: String
        get() = DiscourseUserActionKind.fromCode(actionType).copy.text
}

/**
 * 处于社区人工审核队列中的待审核帖子/话题条目（来自 `/posts/{username}/pending.json`）
 */
@Serializable
data class PendingPostItem(
    val id: Long,
    val title: String,
    val rawText: String = "",
    val categoryId: Int? = null,
    val categoryName: String = "",
    val topicId: Int? = null,
    val topicUrl: String? = null,
    val username: String = "",
    val createdAtText: String = ""
) {
    val isReply: Boolean
        get() = (topicId ?: 0) > 0
}

/**
 * 全局搜索结果条目（来自 `/search.json?q=...`）
 */
@Serializable
data class CommunitySearchResult(
    val topicId: Int,
    val postNumber: Int = 1,
    val title: String,
    val blurb: String = "",
    val username: String = "",
    val avatarTemplate: String = "",
    val createdAtText: String = "",
    val categoryName: String = LinDoNetworkCopy.DEFAULT_TECH_CATEGORY.text,
    val categoryColorHex: String = "0E76BD",
    val likeCount: Int = 0,
    val postsCount: Int = 1,
    val visited: Boolean = false
)

typealias SearchHitItem = CommunitySearchResult

@Immutable
@Serializable
data class CommunitySearchUserHit(
    val username: String,
    val name: String? = null,
    val avatarTemplate: String = "",
    val trustLevel: Int? = null
)

@Immutable
@Serializable
data class CommunitySearchTagHit(
    val name: String,
    val topicCount: Int = 0
)

/**
 * 全站搜索分页结果（携带 Discourse `grouped_search_result.more_full_page_results` 权威分页标记，以及匹配用户与标签）
 */
@Immutable
@Serializable
data class SearchPageResult(
    val items: List<CommunitySearchResult>,
    val hasMore: Boolean,
    val users: List<CommunitySearchUserHit> = emptyList(),
    val tags: List<CommunitySearchTagHit> = emptyList()
)

/**
 * 站内私信发送结果状态：区分直接送达、进入审核队列 (`enqueued`) 与失败
 */
@Serializable
enum class PrivateMessageSendOutcome {
    SENT,
    ENQUEUED,
    FAILED
}

@Immutable
@Serializable
data class PrivateMessageSendResult(
    val topicId: Int? = null,
    val enqueued: Boolean = false,
    val errorMessage: String? = null,
    val outcome: PrivateMessageSendOutcome = when {
        enqueued -> PrivateMessageSendOutcome.ENQUEUED
        topicId != null && topicId > 0 && errorMessage == null -> PrivateMessageSendOutcome.SENT
        else -> PrivateMessageSendOutcome.FAILED
    }
) {
    val isSuccess: Boolean
        get() = outcome == PrivateMessageSendOutcome.SENT || outcome == PrivateMessageSendOutcome.ENQUEUED
}

/** Resolves Discourse badge records without inferring awards from titles or device metadata. */
object BadgeInjector {
    private val knownBadgesById = java.util.concurrent.ConcurrentHashMap<Int, GrantedBadge>()

    fun lookupBadgeById(badgeId: Int): GrantedBadge? = knownBadgesById[badgeId]

    fun readBadgeDefinitions(element: JsonElement?): List<GrantedBadge> = when (element) {
        is JsonObject -> element.mapNotNull { (key, value) ->
            (value as? JsonObject)?.let { parseGrantedBadge(it, fallbackId = key.toIntOrNull() ?: 0) }
        }
        is JsonArray -> element.mapNotNull { (it as? JsonObject)?.let { obj -> parseGrantedBadge(obj) } }
        else -> emptyList()
    }

    fun readFeaturedBadges(root: JsonObject, user: JsonObject): List<GrantedBadge> {
        val featuredIds = user["featured_user_badge_ids"] as? JsonArray ?: return emptyList()
        val definitions = readBadgeDefinitions(root["badges"]).associateBy { it.id }
        val grants = (root["user_badges"] as? JsonArray).orEmpty()
            .mapNotNull { it as? JsonObject }
            .associateBy { it["id"]?.jsonPrimitive?.intOrNull }
        return featuredIds.mapNotNull { id ->
            val grant = grants[(id as? JsonPrimitive)?.intOrNull] ?: return@mapNotNull null
            val badgeId = grant["badge_id"]?.jsonPrimitive?.intOrNull ?: return@mapNotNull null
            val badge = definitions[badgeId] ?: return@mapNotNull null
            badge.copy(
                count = grant["count"]?.jsonPrimitive?.intOrNull ?: 1,
                grantedAtText = grant["granted_at"]?.jsonPrimitive?.contentOrNull.orEmpty().take(10)
            )
        }.distinctBy { it.id }
    }

    fun readTopicAuthorBadges(root: JsonObject): Map<Int, List<GrantedBadge>>? {
        val stream = root["post_stream"] as? JsonObject
        readBadgeDefinitions(root["badges"])
        readBadgeDefinitions(stream?.get("badges"))
        val payload = (root["user_badges"] ?: stream?.get("user_badges")) as? JsonObject ?: return null
        val definitions = readBadgeDefinitions(payload["badges"])
        if (definitions.isEmpty()) return emptyMap()
        val badgesById = definitions.associateBy { it.id }
        val users = when (val element = payload["users"]) {
            is JsonObject -> element.values
            is JsonArray -> element
            else -> emptyList()
        }
        return buildMap {
            for (user in users) {
                val record = user as? JsonObject ?: continue
                val userId = record["id"]?.jsonPrimitive?.intOrNull ?: continue
                val ids = record["badge_ids"] as? JsonArray ?: continue
                val badges = ids.mapNotNull { badgesById[(it as? JsonPrimitive)?.intOrNull] }
                    .distinctBy { it.id }
                val highestTrustBadge = badges.filter { it.badgeGroupingId == 4 && it.id in 1..4 }
                    .maxOfOrNull { it.id }
                put(userId, badges.filter { it.badgeGroupingId != 4 || it.id !in 1..4 || it.id == highestTrustBadge })
            }
        }
    }

    fun parseGrantedBadge(obj: JsonObject, fallbackId: Int = 0, isFirstGrant: Boolean = false): GrantedBadge {
        val nestedBadge = obj["badge"] as? JsonObject
        val target = nestedBadge ?: obj
        // 关键修复：当 obj 是 UserBadge 记录（同时含 id=记录主键 与 badge_id=徽章ID）时，必须优先取 badge_id！
        val resolvedId = nestedBadge?.get("id")?.jsonPrimitive?.intOrNull
            ?: obj["badge_id"]?.jsonPrimitive?.intOrNull
            ?: target["id"]?.jsonPrimitive?.intOrNull
            ?: fallbackId
        val rawNameCandidate = target["name"]?.jsonPrimitive?.contentOrNull
            ?: obj["badge_name"]?.jsonPrimitive?.contentOrNull
        val rawSlugCandidate = target["slug"]?.jsonPrimitive?.contentOrNull
            ?: obj["badge_slug"]?.jsonPrimitive?.contentOrNull
        val known = knownBadgesById[resolvedId]
        val rawName = rawNameCandidate
            ?: known?.name
            ?: LinDoCommonCopy.BADGE_NUMBER_FALLBACK.format(resolvedId)
        val rawSlug = rawSlugCandidate
            ?: known?.slug
            ?: ""
        val rawIcon = target["icon"]?.jsonPrimitive?.contentOrNull
            ?: known?.icon
        val rawDescription = sanitizeBadgeHtmlText(
            target["description"]?.jsonPrimitive?.contentOrNull ?: known?.description ?: ""
        )
        val rawLongDescription = sanitizeBadgeHtmlText(
            target["long_description"]?.jsonPrimitive?.contentOrNull ?: known?.longDescription ?: ""
        )
        val badge = GrantedBadge(
            id = if (resolvedId != 0) resolvedId else (known?.id ?: 0),
            name = rawName,
            description = rawDescription,
            longDescription = rawLongDescription,
            badgeTypeId = target["badge_type_id"]?.jsonPrimitive?.intOrNull ?: known?.badgeTypeId ?: 3,
            icon = if ("icon" in target) target["icon"]?.jsonPrimitive?.contentOrNull else rawIcon,
            imageUrl = when {
                "image_url" in target || "image" in target ->
                    target["image_url"]?.jsonPrimitive?.contentOrNull ?: target["image"]?.jsonPrimitive?.contentOrNull
                else -> known?.imageUrl
            },
            slug = rawSlug,
            grantCount = target["grant_count"]?.jsonPrimitive?.intOrNull ?: known?.grantCount ?: 0,
            allowTitle = target["allow_title"]?.jsonPrimitive?.booleanOrNull ?: known?.allowTitle ?: false,
            badgeGroupingId = target["badge_grouping_id"]?.jsonPrimitive?.intOrNull ?: known?.badgeGroupingId ?: 0,
            isFirstTimeGrant = isFirstGrant,
            count = obj["count"]?.jsonPrimitive?.intOrNull
                ?: target["count"]?.jsonPrimitive?.intOrNull
                ?: 1,
            grantedAtText = obj["granted_at"]?.jsonPrimitive?.contentOrNull
                ?: target["granted_at"]?.jsonPrimitive?.contentOrNull
                ?: "",
            isEarned = true,
            topicId = obj["topic_id"]?.jsonPrimitive?.intOrNull ?: 0,
            topicTitle = obj["topic_title"]?.jsonPrimitive?.contentOrNull ?: "",
            postNumber = obj["post_number"]?.jsonPrimitive?.intOrNull ?: 0
        )
        if (badge.id > 0 && rawNameCandidate != null && !isFirstGrant) {
            knownBadgesById[badge.id] = badge
        }
        return badge
    }
}
