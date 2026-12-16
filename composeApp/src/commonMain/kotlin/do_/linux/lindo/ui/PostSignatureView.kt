package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import coil3.compose.LocalPlatformContext
import coil3.request.ImageRequest
import do_.linux.lindo.core.diagnostics.DiagnosticCategory
import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.ui.components.LocalLinDoListScrolling
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.sync.Semaphore
import java.net.SocketTimeoutException
import java.net.URI
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicLong

internal enum class SignatureRenderKind {
    EMPTY,
    STATIC_OR_RASTER,
    ANIMATED_SVG
}

internal data class NormalizedPostSignature(
    val sanitizedHtml: String,
    val plainTextFallback: String,
    val singleImageUrl: String?,
    val primaryLinkUrl: String?,
    val kind: SignatureRenderKind,
    val darkImageUrl: String? = null,
    val lightImageUrl: String? = null
) {
    fun resolveStaticImageUrl(isDark: Boolean): String? =
        if (isDark) (darkImageUrl ?: singleImageUrl) else (lightImageUrl ?: singleImageUrl)
}

private val BARE_URL_SIGNATURE_REGEX = Regex(
    """^(https?://\S+|//\S+|/uploads/\S+)$""",
    RegexOption.IGNORE_CASE
)
private val MD_IMAGE_SIGNATURE_REGEX = Regex(
    """^!\[[^\]]*]\((https?://[^\s)]+|//[^\s)]+|/uploads/[^\s)]+)\)$""",
    RegexOption.IGNORE_CASE
)
private val FORBIDDEN_TAG_BLOCK_REGEX = Regex(
    """<(script|iframe|object|embed|foreignObject|audio|video|form|meta|base|applet)\b[^>]*>[\s\S]*?</\1\s*>""",
    RegexOption.IGNORE_CASE
)
private val FORBIDDEN_TAG_SELF_REGEX = Regex(
    """<(script|iframe|object|embed|foreignObject|audio|video|form|meta|base|applet|input|button|textarea)\b[^>]*/?>""",
    RegexOption.IGNORE_CASE
)
private val INLINE_EVENT_ATTR_REGEX = Regex(
    """\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""",
    RegexOption.IGNORE_CASE
)
private val UNSAFE_HREF_SRC_REGEX = Regex(
    """\b(href|src|xlink:href)\s*=\s*(?:"\s*(?:javascript:|vbscript:|data:text/html)[^"]*"|'\s*(?:javascript:|vbscript:|data:text/html)[^']*')""",
    RegexOption.IGNORE_CASE
)
private val IMG_SRC_REGEX = Regex(
    """<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>""",
    RegexOption.IGNORE_CASE
)
private val SOURCE_TAG_REGEX = Regex("""<source\b[^>]*>""", RegexOption.IGNORE_CASE)
private val MEDIA_ATTR_REGEX = Regex("""\bmedia\s*=\s*(?:"([^"]*)"|'([^']*)')""", RegexOption.IGNORE_CASE)
private val SRCSET_ATTR_REGEX = Regex("""\bsrcset\s*=\s*(?:"([^"]+)"|'([^']+)')""", RegexOption.IGNORE_CASE)
private val PREFERS_DARK_MEDIA_REGEX = Regex("""prefers-color-scheme\s*:\s*dark\b""", RegexOption.IGNORE_CASE)
private val PREFERS_LIGHT_MEDIA_REGEX = Regex("""prefers-color-scheme\s*:\s*light\b""", RegexOption.IGNORE_CASE)
private val ANCHOR_HREF_REGEX = Regex(
    """<a\b[^>]*?\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>""",
    RegexOption.IGNORE_CASE
)
private val DIRECT_SIGNATURE_IMAGE_HREF_REGEX = Regex(
    """\.(?:png|jpe?g|webp|gif|avif|bmp|svg)(?:[?#]|$)|/uploads/(?:default|short-url)/|(?:^|//)(?:[^/]+\.)?ldstatic\.com/(?:original|optimized)/""",
    RegexOption.IGNORE_CASE
)

internal fun isDirectSignatureImageAssetHref(rawUrl: String): Boolean {
    val clean = rawUrl.trim()
    if (clean.isEmpty()) return false
    return DIRECT_SIGNATURE_IMAGE_HREF_REGEX.containsMatchIn(clean)
}
private val HTML_TAG_STRIP_REGEX = Regex("""<[^>]+>""")
private val INLINE_SVG_ANIM_REGEX = Regex(
    """<animate\b|<animateTransform\b|<animateMotion\b|<set\b|@keyframes\b|animation(?:-name)?\s*:""",
    RegexOption.IGNORE_CASE
)
internal fun hasSignatureAnimation(svg: String): Boolean = INLINE_SVG_ANIM_REGEX.containsMatchIn(svg)

// A decoded first frame alone cannot play SVG animations. The Android signature
// decoder keeps the original image on the same cache entry as its placeholder.
internal interface SignatureSvgSource {
    val svgDataUrl: String
}

private val KNOWN_DYNAMIC_SVG_HOST_HINTS = listOf(
    "readme-typing-svg",
    "github-readme-stats",
    "shields.io",
    "komarev.com",
    "wakatime.com/badge",
    "capsule-render",
    "skillicons.dev",
    "streak-stats",
    "activity-graph"
)

internal fun resolveSignatureAssetUrl(rawUrl: String): String {
    val trimmed = rawUrl.trim()
    if (trimmed.startsWith("upload://", ignoreCase = true)) {
        val token = trimmed.substring("upload://".length).trimStart('/')
        return if (token.isNotEmpty()) "https://linux.do/uploads/short-url/$token" else ""
    }
    return when {
        trimmed.startsWith("https://", ignoreCase = true) ||
            trimmed.startsWith("http://", ignoreCase = true) -> trimmed
        trimmed.startsWith("//") -> "https:$trimmed"
        trimmed.startsWith("/") -> "https://linux.do$trimmed"
        else -> trimmed
    }
}

private fun escapeHtmlAttr(value: String): String = buildString(value.length + 8) {
    for (ch in value) {
        when (ch) {
            '&' -> append("&amp;")
            '"' -> append("&quot;")
            '\'' -> append("&#39;")
            '<' -> append("&lt;")
            '>' -> append("&gt;")
            else -> append(ch)
        }
    }
}

internal fun isFirstPartyProtectedSignatureHost(rawUrl: String): Boolean {
    val clean = rawUrl.trim().lowercase()
    if (!clean.startsWith("https://") && !clean.startsWith("http://")) return false
    val authority = clean.substringAfter("://").substringBefore('/').substringBefore('?').substringBefore('#')
    val host = authority.substringAfterLast('@').substringBefore(':').trim()
    return host == "linux.do" || host.endsWith(".linux.do")
}

internal fun isAllowedSignatureWebViewRequestUrl(
    rawUrl: String?,
    isForMainFrame: Boolean
): Boolean {
    val url = rawUrl?.trim().orEmpty()
    if (url.isEmpty()) return false
    if (isForMainFrame) {
        return url.startsWith("about:blank", ignoreCase = true) ||
            url.startsWith("about:srcdoc", ignoreCase = true) ||
            url.startsWith("data:text/html", ignoreCase = true)
    }
    if (url.startsWith("about:blank", ignoreCase = true) ||
        url.startsWith("data:image/", ignoreCase = true)
    ) {
        return true
    }
    if (!url.startsWith("https://", ignoreCase = true)) return false
    val authority = url.substring(8)
        .substringBefore('/')
        .substringBefore('?')
        .substringBefore('#')
        .substringAfterLast('@')
    val host = if (authority.startsWith("[")) {
        authority.substringBefore(']') + "]"
    } else {
        authority.substringBefore(':')
    }.trim().lowercase()
    if (host.isEmpty() ||
        host == "localhost" ||
        host == "127.0.0.1" ||
        host == "::1" ||
        host == "[::1]" ||
        host == "appassets.androidplatform.net"
    ) {
        return false
    }
    // Auxiliary signature WebViews must never hit `linux.do` origin directly outside the single-flight bridge.
    if (host == "linux.do" || host.endsWith(".linux.do")) return false
    return true
}

internal fun isLikelySvgSignatureUrl(url: String): Boolean {
    val clean = url.trim().lowercase()
    if (clean.isEmpty()) return false
    val pathPart = clean.substringBefore('#').substringBefore('?')
    if (pathPart.endsWith(".svg")) return true
    if ("format=svg" in clean || ".svg?" in clean || "/svg" in pathPart) return true
    return KNOWN_DYNAMIC_SVG_HOST_HINTS.any { hint -> hint in clean }
}

private fun extractFirstSrcsetUrl(rawSrcset: String): String? {
    val firstEntry = rawSrcset.trim().substringBefore(',').trim()
    val rawUrl = firstEntry.substringBefore(' ').substringBefore('\t').trim()
    return rawUrl.takeIf { it.isNotEmpty() }?.let(::resolveSignatureAssetUrl)
}

private fun pinPictureSourcesToTheme(fragment: String, isDark: Boolean): String {
    if (!fragment.contains("<source", ignoreCase = true)) return fragment
    return SOURCE_TAG_REGEX.replace(fragment) { match ->
        val tag = match.value
        val mediaMatch = MEDIA_ATTR_REGEX.find(tag) ?: return@replace tag
        val mediaVal = mediaMatch.groupValues[1].ifEmpty { mediaMatch.groupValues[2] }
        val pinnedMedia = when {
            PREFERS_DARK_MEDIA_REGEX.containsMatchIn(mediaVal) -> if (isDark) "all" else "not all"
            PREFERS_LIGHT_MEDIA_REGEX.containsMatchIn(mediaVal) -> if (!isDark) "all" else "not all"
            else -> return@replace tag
        }
        tag.replaceRange(mediaMatch.range, """media="$pinnedMedia"""")
    }
}

internal fun normalizeAndClassifySignature(rawSignature: String?): NormalizedPostSignature {
    val trimmed = rawSignature?.trim().orEmpty()
    if (trimmed.isEmpty()) {
        return NormalizedPostSignature("", "", null, null, SignatureRenderKind.EMPTY)
    }

    val expandedHtml = when {
        '<' !in trimmed && BARE_URL_SIGNATURE_REGEX.matches(trimmed) -> {
            val resolved = resolveSignatureAssetUrl(trimmed)
            """<img class="signature-img" src="${escapeHtmlAttr(resolved)}" alt="signature" />"""
        }
        MD_IMAGE_SIGNATURE_REGEX.matches(trimmed) -> {
            val url = MD_IMAGE_SIGNATURE_REGEX.find(trimmed)?.groupValues?.getOrNull(1).orEmpty()
            val resolved = resolveSignatureAssetUrl(url)
            """<img class="signature-img" src="${escapeHtmlAttr(resolved)}" alt="signature" />"""
        }
        else -> trimmed
    }

    var sanitized = FORBIDDEN_TAG_BLOCK_REGEX.replace(expandedHtml, "")
    sanitized = FORBIDDEN_TAG_SELF_REGEX.replace(sanitized, "")
    sanitized = INLINE_EVENT_ATTR_REGEX.replace(sanitized, "")
    sanitized = UNSAFE_HREF_SRC_REGEX.replace(sanitized, "")
    sanitized = sanitized.replace(Regex("""\bsrc\s*=\s*"/uploads/""", RegexOption.IGNORE_CASE), """src="https://linux.do/uploads/""")
        .replace(Regex("""\bsrc\s*=\s*'/uploads/""", RegexOption.IGNORE_CASE), """src='https://linux.do/uploads/""")
        .replace(Regex("""\bsrcset\s*=\s*"/uploads/""", RegexOption.IGNORE_CASE), """srcset="https://linux.do/uploads/""")
        .replace(Regex("""\bsrcset\s*=\s*'/uploads/""", RegexOption.IGNORE_CASE), """srcset='https://linux.do/uploads/""")
        .trim()

    if (sanitized.isEmpty()) {
        return NormalizedPostSignature("", "", null, null, SignatureRenderKind.EMPTY)
    }

    val imgUrls = IMG_SRC_REGEX.findAll(sanitized)
        .map { (it.groupValues[1].ifEmpty { it.groupValues[2] }).trim() }
        .filter { it.isNotEmpty() }
        .map(::resolveSignatureAssetUrl)
        .toList()

    var darkSourceUrl: String? = null
    var lightSourceUrl: String? = null
    val sourceUrls = ArrayList<String>(2)
    for (match in SOURCE_TAG_REGEX.findAll(sanitized)) {
        val tag = match.value
        val srcsetVal = SRCSET_ATTR_REGEX.find(tag)?.let { it.groupValues[1].ifEmpty { it.groupValues[2] } }
            ?: continue
        val resolvedSrcsetUrl = extractFirstSrcsetUrl(srcsetVal) ?: continue
        sourceUrls.add(resolvedSrcsetUrl)
        val mediaVal = MEDIA_ATTR_REGEX.find(tag)?.let { it.groupValues[1].ifEmpty { it.groupValues[2] } }.orEmpty()
        if (darkSourceUrl == null && PREFERS_DARK_MEDIA_REGEX.containsMatchIn(mediaVal)) {
            darkSourceUrl = resolvedSrcsetUrl
        } else if (lightSourceUrl == null && PREFERS_LIGHT_MEDIA_REGEX.containsMatchIn(mediaVal)) {
            lightSourceUrl = resolvedSrcsetUrl
        }
    }

    val rawFirstLink = ANCHOR_HREF_REGEX.find(sanitized)
        ?.let { (it.groupValues[1].ifEmpty { it.groupValues[2] }).trim() }
        ?.takeIf { it.isNotEmpty() }
        ?.let(::resolveSignatureAssetUrl)

    val plainText = HTML_TAG_STRIP_REGEX.replace(sanitized, " ")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace(Regex("""\s+"""), " ")
        .trim()

    val hasInlineSvg = sanitized.contains("<svg", ignoreCase = true)
    val hasAnimatedInlineSvg = hasInlineSvg && hasSignatureAnimation(sanitized)
    val allImageUrls = if (sourceUrls.isEmpty()) imgUrls else (imgUrls + sourceUrls)
    val firstLink = rawFirstLink?.takeIf { href ->
        plainText.isNotEmpty() || (href !in allImageUrls && !isDirectSignatureImageAssetHref(href))
    }
    val hasFirstPartyProtectedAsset = allImageUrls.any(::isFirstPartyProtectedSignatureHost)
    val hasSvgImageUrl = !hasFirstPartyProtectedAsset && allImageUrls.any(::isLikelySvgSignatureUrl)

    if (!hasInlineSvg && allImageUrls.isEmpty() && plainText.isEmpty()) {
        return NormalizedPostSignature("", "", null, null, SignatureRenderKind.EMPTY)
    }

    val singleImage = if (!hasInlineSvg && imgUrls.size == 1 && plainText.isEmpty()) {
        imgUrls.first()
    } else {
        imgUrls.firstOrNull() ?: darkSourceUrl ?: lightSourceUrl
    }

    val kind = if (hasAnimatedInlineSvg || hasSvgImageUrl) {
        SignatureRenderKind.ANIMATED_SVG
    } else {
        SignatureRenderKind.STATIC_OR_RASTER
    }

    return NormalizedPostSignature(
        sanitizedHtml = sanitized,
        plainTextFallback = plainText,
        singleImageUrl = singleImage,
        primaryLinkUrl = firstLink,
        kind = kind,
        darkImageUrl = darkSourceUrl,
        lightImageUrl = lightSourceUrl
    )
}

// The source is the actual image chosen for this theme. Replace picture candidates
// too, so a raster srcset cannot override the animated image. Keep real links and text.
internal fun NormalizedPostSignature.animationFragment(svgDataUrl: String?): String? {
    if (svgDataUrl != null && !sanitizedHtml.contains("<svg", ignoreCase = true)) {
        val fragment = SOURCE_TAG_REGEX.replace(sanitizedHtml, "")
        val image = IMG_SRC_REGEX.find(fragment) ?: return null
        return fragment.replaceRange(image.range, """<img alt="signature" src="${escapeHtmlAttr(svgDataUrl)}" />""")
    }
    return sanitizedHtml.takeIf { kind == SignatureRenderKind.ANIMATED_SVG }
}

internal fun buildSignatureWebViewDocument(sanitizedFragment: String, isDark: Boolean): String {
    val scheme = if (isDark) "dark" else "light"
    val fg = if (isDark) "#9CA3AF" else "#6B7280"
    val linkFg = if (isDark) "#E5B84B" else "#B45309"
    val themedFragment = pinPictureSourcesToTheme(sanitizedFragment, isDark)
    return """
        <!DOCTYPE html>
        <html style="color-scheme: $scheme;">
        <head>
        <meta charset="utf-8" />
        <meta name="color-scheme" content="$scheme" />
        <meta name="referrer" content="no-referrer" />
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
        <style>
          :root, html, body {
            color-scheme: $scheme;
            margin: 0;
            padding: 0;
            background: transparent;
            color: $fg;
            font-family: -apple-system, BlinkMacSystemFont, sans-serif;
            font-size: 12px;
            line-height: 1.4;
            max-height: 60px;
            overflow: hidden;
            user-select: none;
            -webkit-user-select: none;
          }
          .sig-wrap {
            display: flex;
            align-items: center;
            max-height: 60px;
            overflow: hidden;
            contain: layout paint style;
            transform: translateZ(0);
            backface-visibility: hidden;
          }
          p { margin: 0; }
          a { color: $linkFg; text-decoration: none; }
          * {
            filter: none !important;
            backdrop-filter: none !important;
            box-shadow: none !important;
          }
          img, svg {
            color-scheme: $scheme;
            max-height: 58px !important;
            max-width: 100% !important;
            width: auto;
            height: auto;
            object-fit: contain;
            display: block;
            transform: translateZ(0);
            backface-visibility: hidden;
          }
        </style>
        </head>
        <body><div class="sig-wrap">$themedFragment</div></body>
        </html>
    """.trimIndent()
}

/**
 * Global concurrency cap for viewport-mounted animated SVG signature WebViews.
 * At most [MAX_ACTIVE_SLOTS] instances can be alive simultaneously across the entire reader;
 * additional visible signatures keep the static placeholder while waiting in FIFO order.
 */
internal object AnimatedSignatureSlotPool {
    const val MAX_ACTIVE_SLOTS = 3
    private val lock = Any()
    private val nextToken = AtomicLong(1L)
    private val activeTokens = HashSet<Long>()
    private val slots = Semaphore(MAX_ACTIVE_SLOTS)

    suspend fun acquire(): Long {
        slots.acquire()
        return synchronized(lock) { nextToken.getAndIncrement().also { activeTokens.add(it) } }
    }

    fun tryAcquire(): Long? {
        synchronized(lock) {
            if (!slots.tryAcquire()) return null
            val token = nextToken.getAndIncrement()
            activeTokens.add(token)
            return token
        }
    }

    fun release(token: Long?) {
        if (token == null || token <= 0L) return
        if (synchronized(lock) { activeTokens.remove(token) }) slots.release()
    }

    fun activeCountForTest(): Int = synchronized(lock) { activeTokens.size }

    fun resetForTest() {
        val tokens = synchronized(lock) { activeTokens.toList() }
        tokens.forEach(::release)
    }
}

internal expect fun ImageRequest.Builder.configureSignatureAnimation(allowAnimated: Boolean): ImageRequest.Builder

@Composable
internal expect fun PlatformAnimatedSvgSignatureBox(
    htmlDocument: String,
    isDark: Boolean,
    primaryLinkUrl: String?,
    onOpenLink: (String) -> Unit,
    onAnimationFailed: () -> Unit,
    fallbackContent: @Composable () -> Unit,
    modifier: Modifier = Modifier
)

// Keep repeated signatures from filling the diagnostic ring. URLs and exception
// messages may contain private paths, query strings or embedded image data.
private val loggedSignatureFailures = mutableSetOf<String>()

private fun logSignatureFailure(url: String?, reason: String) {
    val host = url?.takeIf { it.startsWith("https://", true) || it.startsWith("http://", true) }
        ?.let { runCatching { URI(it).host }.getOrNull() } ?: "unknown"
    val key = "host=$host reason=$reason"
    val firstFailure = synchronized(loggedSignatureFailures) {
        loggedSignatureFailures.size < 12 && loggedSignatureFailures.add(key)
    }
    if (firstFailure) {
        LinDoDiagnosticLogger.info(DiagnosticCategory.NETWORK, "SignatureImage", "签名图片加载失败 · $key")
    }
}

@Composable
internal fun PostSignatureSection(
    post: PostItemModel,
    enableAnimations: Boolean,
    onOpenLink: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    if (LocalImmersiveReaderStyle.current.active) return
    val prefs = CommunityCustomization.preferences
    if (!prefs.showPostSignatures) return
    if (post.isSmallAction || !post.actionCode.isNullOrBlank()) return
    if (
        post.cookedHtml.contains("帖子已被作者删除") ||
        post.cookedHtml.contains("(post deleted by author)", ignoreCase = true)
    ) {
        return
    }
    val rawSig = post.userSignature?.takeIf { it.isNotBlank() } ?: return
    val normalized = remember(rawSig) { normalizeAndClassifySignature(rawSig) }
    if (normalized.kind == SignatureRenderKind.EMPTY) return

    val palette = LocalPalette.current
    val isWindowFocused = LocalWindowInfo.current.isWindowFocused
    val isListScrolling = LocalLinDoListScrolling.current
    // 动态签名独立于「界面动态效果（动态头像/装饰光环）」，仅受「播放动态签名」开关、轻量主题与窗口焦点控制
    val allowAnimated = prefs.playAnimatedSignatures &&
        !palette.isLightweight &&
        isWindowFocused

    var isInViewport by remember(post.id) { mutableStateOf(false) }
    val imgUrl = normalized.resolveStaticImageUrl(palette.isDark)
    var imageFailed by remember(post.id, rawSig, imgUrl) { mutableStateOf(false) }
    var animationFailed by remember(post.id, rawSig, imgUrl) { mutableStateOf(false) }
    var svgDataUrl by remember(post.id, rawSig, imgUrl, allowAnimated) { mutableStateOf<String?>(null) }
    val fragment = remember(normalized, svgDataUrl) { normalized.animationFragment(svgDataUrl) }
    // A WebView can still render an external SVG that the static decoder rejected.
    val canAnimate = allowAnimated && !animationFailed && fragment != null && isAndroidRuntime
    val fallbackUrl = imgUrl?.takeUnless { imageFailed }
    if (!canAnimate && fallbackUrl == null && normalized.plainTextFallback.isBlank()) return

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(top = 10.dp)
            .heightIn(max = 68.dp)
            .clipToBounds()
            .onGloballyPositioned { coords ->
                if (!coords.isAttached) {
                    if (isInViewport) isInViewport = false
                    return@onGloballyPositioned
                }
                val rootBounds = coords.boundsInRoot()
                val visible = rootBounds.width > 4f && rootBounds.height > 4f
                if (visible != isInViewport) {
                    isInViewport = visible
                }
            }
            .testTag("post_signature_${post.postNumber}")
    ) {
        HorizontalDivider(
            thickness = 0.5.dp,
            color = palette.hairline.copy(alpha = 0.55f),
            modifier = Modifier.padding(bottom = 7.dp)
        )

        val shouldPlay = canAnimate && isInViewport && !isListScrolling
        var acquired by remember(post.id, rawSig) { mutableStateOf(false) }
        LaunchedEffect(post.id, rawSig, shouldPlay) {
            if (!shouldPlay) return@LaunchedEffect
            kotlinx.coroutines.delay(240L)
            val token = AnimatedSignatureSlotPool.acquire()
            try {
                acquired = true
                awaitCancellation()
            } finally {
                acquired = false
                AnimatedSignatureSlotPool.release(token)
            }
        }

        val fallbackComposable: @Composable () -> Unit = {
            StaticOrRasterSignatureContent(
                normalized = normalized,
                imgUrl = fallbackUrl,
                allowAnimated = allowAnimated,
                onOpenLink = onOpenLink,
                onImageFailed = { error ->
                    imageFailed = true
                    val timeout = generateSequence(error) { it.cause }.take(5)
                        .any { it is SocketTimeoutException || it is TimeoutException }
                    logSignatureFailure(imgUrl, if (timeout) "timeout" else "error")
                },
                onAnimatedSvg = { svgDataUrl = it }
            )
        }

        if (acquired && shouldPlay && fragment != null) {
            val htmlDoc = remember(fragment, palette.isDark) {
                buildSignatureWebViewDocument(fragment, palette.isDark)
            }
            PlatformAnimatedSvgSignatureBox(
                htmlDocument = htmlDoc,
                isDark = palette.isDark,
                primaryLinkUrl = normalized.primaryLinkUrl,
                onOpenLink = onOpenLink,
                onAnimationFailed = {
                    animationFailed = true
                    logSignatureFailure(imgUrl, "animation")
                },
                fallbackContent = fallbackComposable,
                modifier = Modifier.fillMaxWidth().heightIn(max = 60.dp)
            )
        } else {
            fallbackComposable()
        }
    }
}

@Composable
private fun StaticOrRasterSignatureContent(
    normalized: NormalizedPostSignature,
    imgUrl: String?,
    allowAnimated: Boolean,
    onOpenLink: (String) -> Unit,
    onImageFailed: (Throwable) -> Unit,
    onAnimatedSvg: (String) -> Unit
) {
    val palette = LocalPalette.current
    val platformCtx = LocalPlatformContext.current
    val clickMod = if (!normalized.primaryLinkUrl.isNullOrBlank()) {
        Modifier.clickable { onOpenLink(normalized.primaryLinkUrl) }
    } else {
        Modifier
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = 60.dp)
            .then(clickMod),
        verticalArrangement = Arrangement.spacedBy(3.dp)
    ) {
        if (!imgUrl.isNullOrBlank()) {
            val req = remember(platformCtx, imgUrl, allowAnimated) {
                ImageRequest.Builder(platformCtx)
                    .data(imgUrl)
                    .configureSignatureAnimation(allowAnimated)
                    .build()
            }
            AsyncImage(
                model = req,
                contentDescription = "个人签名",
                onError = { onImageFailed(it.result.throwable) },
                onSuccess = { state ->
                    (state.result.image as? SignatureSvgSource)?.let { onAnimatedSvg(it.svgDataUrl) }
                },
                contentScale = ContentScale.Fit,
                alignment = Alignment.CenterStart,
                filterQuality = FilterQuality.Medium,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = if (normalized.plainTextFallback.isNotEmpty()) 42.dp else 58.dp)
            )
        }
        if (normalized.plainTextFallback.isNotEmpty()) {
            Text(
                text = normalized.plainTextFallback,
                fontSize = 11.8.sp,
                lineHeight = 16.sp,
                color = palette.inkTertiary,
                maxLines = if (imgUrl != null) 1 else 2,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}
