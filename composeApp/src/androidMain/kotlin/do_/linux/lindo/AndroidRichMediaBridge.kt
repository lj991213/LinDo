package do_.linux.lindo

import android.Manifest
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.MediaMetadataRetriever
import android.media.MediaPlayer
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.SystemClock
import android.provider.MediaStore
import android.util.LruCache
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.MediaController
import android.widget.VideoView
import androidx.core.content.ContextCompat
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.viewinterop.AndroidView
import do_.linux.lindo.core.network.CookieSentinel
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import do_.linux.lindo.ui.AudioPlaybackState
import do_.linux.lindo.ui.PlatformAudioController
import do_.linux.lindo.ui.VideoPreviewMetadata
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.coroutineContext

internal suspend fun saveImageToAndroidGallery(
    context: Context,
    imageUrl: String,
    suggestedFileName: String,
    requestLegacyWritePermission: (suspend () -> Boolean)? = null,
    saveViaSafFallback: (suspend (fileName: String, mime: String, bytes: ByteArray) -> Result<String>)? = null
): Result<String> = withContext(Dispatchers.IO) {
    runCatching {
        val bytes = fetchImageBytes(imageUrl)
            ?: error("下载图片失败，请稍后重试")
        val cleanName = suggestedFileName
            .replace(Regex("""[^a-zA-Z0-9._-]"""), "_")
            .ifBlank { "lindo_${System.currentTimeMillis()}.jpg" }
        val mime = when (cleanName.substringAfterLast('.', "").lowercase()) {
            "png" -> "image/png"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            else -> "image/jpeg"
        }
        val finalName = if (cleanName.contains('.')) cleanName else "$cleanName.jpg"

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resolver = context.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, finalName)
                put(MediaStore.Images.Media.MIME_TYPE, mime)
                put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/LinDo")
                put(MediaStore.Images.Media.IS_PENDING, 1)
            }
            val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                ?: error("无法写入系统相册")
            try {
                resolver.openOutputStream(uri)?.use { out ->
                    out.write(bytes)
                    out.flush()
                } ?: error("无法打开相册输出流")
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            } catch (e: Throwable) {
                runCatching { resolver.delete(uri, null, null) }
                throw e
            }
            "已保存到相册 Pictures/LinDo"
        } else {
            val hasPerm = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.WRITE_EXTERNAL_STORAGE
            ) == PackageManager.PERMISSION_GRANTED || (requestLegacyWritePermission?.invoke() == true)
            if (hasPerm) {
                val directSave = runCatching {
                    @Suppress("DEPRECATION")
                    val dir = File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES),
                        "LinDo"
                    ).apply { mkdirs() }
                    if (!dir.isDirectory) error("无法创建相册目录 Pictures/LinDo")
                    var outFile = File(dir, finalName)
                    if (outFile.exists()) {
                        val dotIdx = finalName.lastIndexOf('.')
                        val stem = if (dotIdx > 0) finalName.substring(0, dotIdx) else finalName
                        val ext = if (dotIdx > 0) finalName.substring(dotIdx) else ""
                        outFile = File(dir, "${stem}_${System.currentTimeMillis()}$ext")
                    }
                    outFile.writeBytes(bytes)
                    runCatching {
                        MediaScannerConnection.scanFile(
                            context.applicationContext,
                            arrayOf(outFile.absolutePath),
                            arrayOf(mime),
                            null
                        )
                    }
                    "已保存到相册 Pictures/LinDo"
                }
                if (directSave.isSuccess) {
                    directSave.getOrThrow()
                } else if (saveViaSafFallback != null) {
                    saveViaSafFallback(finalName, mime, bytes).getOrThrow()
                } else {
                    throw directSave.exceptionOrNull() ?: IllegalStateException("写入相册失败")
                }
            } else if (saveViaSafFallback != null) {
                saveViaSafFallback(finalName, mime, bytes).getOrThrow()
            } else {
                error("需要存储权限才能保存图片到相册")
            }
        }
    }
}

private const val MAX_IMAGE_DOWNLOAD_BYTES: Int = 25 * 1024 * 1024

private val mediaImageClient: OkHttpClient by lazy {
    LinuxDoRepository.applyLinDoEchAndDoh(OkHttpClient.Builder())
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .addNetworkInterceptor { chain ->
            val request = chain.request()
            val builder = request.newBuilder().removeHeader("Cookie")
            // Strictly attach first-party session cookies ONLY on https://linux.do:443 hops;
            // cross-origin CDN/object-storage redirects receive zero linux.do cookies.
            if (isFirstPartyLinuxDoOrigin(request.url)) {
                val cookies = CookieSentinel.buildSubresourceCookieHeader(
                    urlPath = request.url.encodedPath,
                    targetHost = "linux.do"
                )
                if (cookies.isNotBlank()) builder.header("Cookie", cookies)
                builder.header("Referer", "https://linux.do/")
            }
            val isForumHost = request.url.host.equals("linux.do", ignoreCase = true) ||
                request.url.host.endsWith(".linux.do", ignoreCase = true)
            val isLdStaticHost = request.url.host.equals("ldstatic.com", ignoreCase = true) ||
                request.url.host.endsWith(".ldstatic.com", ignoreCase = true)
            if (isLdStaticHost) {
                builder.header("Referer", "https://linux.do/")
            }
            if (isForumHost || isLdStaticHost) {
                builder.header("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8")
                builder.header("Sec-Fetch-Dest", "image")
                builder.header("Sec-Fetch-Mode", "no-cors")
                builder.header("Sec-Fetch-Site", if (isForumHost) "same-origin" else "cross-site")
            }
            UserApiKeyAuthManager.customUserAgent?.takeIf { it.isNotBlank() }?.let { ua ->
                builder.header("User-Agent", ua)
                if (isForumHost || isLdStaticHost) {
                    do_.linux.lindo.core.network.ClientHints.fromUserAgent(
                        ua,
                        productBrandOverride = UserApiKeyAuthManager.androidWebViewClientHintsBrand
                    ).forEach { (chKey, chVal) ->
                        builder.header(chKey, chVal)
                    }
                }
            }
            chain.proceed(builder.build())
        }
        .build()
}

private val firstPartyRedirectResolverClient: OkHttpClient by lazy {
    LinuxDoRepository.applyLinDoEchAndDoh(OkHttpClient.Builder())
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(5, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .build()
}

private fun isFirstPartyLinuxDoOrigin(url: HttpUrl): Boolean =
    url.isHttps && url.host.equals("linux.do", ignoreCase = true) && url.port == 443

private val nonVideoPreviewHosts = setOf(
    "credit.linux.do",
    "cdk.linux.do",
    "connect.linux.do",
    "mapp.linux.do",
    "app.linux.do"
)

private val nonVideoForumPathRegex = Regex(
    """^/(?:apps(?:-sandbox)?|mapp|mini-?apps?|red-?envelopes?|t|c|u|users|tag|tags|challenge|login|session|my)(?:/|$)""",
    RegexOption.IGNORE_CASE
)

private val nonVideoFileExtensions = setOf(
    "html", "htm", "xhtml", "php", "asp", "aspx", "jsp",
    "json", "xml", "txt", "md", "css", "js", "mjs", "wasm",
    "svg", "png", "jpg", "jpeg", "webp", "gif", "avif", "ico",
    "pdf", "zip", "rar", "7z", "tar", "gz", "apk", "dmg", "exe"
)

/**
 * Preflight filter that rejects web mini-app, interactive forum, and non-video document URLs
 * BEFORE handing them to native Stagefright `MediaMetadataRetriever`.
 */
internal fun isProbableNonVideoPreviewUrl(rawUrl: String): Boolean {
    val trimmed = rawUrl.trim()
    if (trimmed.isEmpty()) return true
    val parsed = trimmed.toHttpUrlOrNull() ?: return true
    if (parsed.scheme != "https" && parsed.scheme != "http") return true
    val host = parsed.host.lowercase().removePrefix("www.")
    if (host in nonVideoPreviewHosts) return true
    val path = parsed.encodedPath.replace(Regex("/{2,}"), "/").lowercase()
    if (host == "linux.do" && nonVideoForumPathRegex.containsMatchIn(path)) return true
    val lastSegment = path.substringAfterLast('/', "")
    val dotIdx = lastSegment.lastIndexOf('.')
    if (dotIdx > 0 && dotIdx < lastSegment.lastIndex) {
        val ext = lastSegment.substring(dotIdx + 1)
        if (ext in nonVideoFileExtensions) return true
    }
    return false
}

internal fun isAcceptableVideoPreviewContentType(rawContentType: String?): Boolean {
    val clean = rawContentType?.substringBefore(';')?.trim()?.lowercase().orEmpty()
    if (clean.isEmpty()) return true
    if (clean.startsWith("video/")) return true
    return clean == "application/octet-stream" ||
        clean == "binary/octet-stream" ||
        clean == "application/mp4" ||
        clean == "application/x-mpegurl" ||
        clean == "application/vnd.apple.mpegurl"
}

internal data class ResolvedMediaPlaybackProbe(
    val url: String,
    val statusCode: Int? = null,
    val contentType: String? = null
)

internal fun shouldExtractVideoPreviewFromProbe(probe: ResolvedMediaPlaybackProbe): Boolean {
    if (isProbableNonVideoPreviewUrl(probe.url)) return false
    val code = probe.statusCode
    if (code != null && code >= 400) return false
    if (code != null && code in setOf(301, 302, 303, 307, 308)) return true
    return isAcceptableVideoPreviewContentType(probe.contentType)
}

internal fun resolveSafeMediaPlaybackUrlWithProbe(rawUrl: String): ResolvedMediaPlaybackProbe {
    var current = rawUrl.toHttpUrlOrNull() ?: return ResolvedMediaPlaybackProbe(rawUrl)
    if (!isFirstPartyLinuxDoOrigin(current)) return ResolvedMediaPlaybackProbe(rawUrl)
    val ua = UserApiKeyAuthManager.customUserAgent?.takeIf { it.isNotBlank() }
    repeat(5) {
        if (!isFirstPartyLinuxDoOrigin(current)) {
            return ResolvedMediaPlaybackProbe(current.toString())
        }
        val reqBuilder = Request.Builder()
            .url(current)
            .head()
            .header("Referer", "https://linux.do/")
            .header("Sec-Fetch-Dest", "video")
            .header("Sec-Fetch-Mode", "no-cors")
            .header("Sec-Fetch-Site", "same-origin")
        val cookies = CookieSentinel.buildSubresourceCookieHeader(
            urlPath = current.encodedPath,
            targetHost = "linux.do"
        )
        if (cookies.isNotBlank()) reqBuilder.header("Cookie", cookies)
        if (ua != null) {
            reqBuilder.header("User-Agent", ua)
            do_.linux.lindo.core.network.ClientHints.fromUserAgent(
                ua,
                productBrandOverride = UserApiKeyAuthManager.androidWebViewClientHintsBrand
            ).forEach { (chKey, chVal) ->
                reqBuilder.header(chKey, chVal)
            }
        }
        val hop = runCatching {
            firstPartyRedirectResolverClient.newCall(reqBuilder.build()).execute().use { resp ->
                Triple(
                    resp.code,
                    resp.header("Content-Type"),
                    if (resp.code in setOf(301, 302, 303, 307, 308)) resp.header("Location") else null
                )
            }
        }.getOrNull() ?: return ResolvedMediaPlaybackProbe(current.toString())
        val location = hop.third ?: return ResolvedMediaPlaybackProbe(
            url = current.toString(),
            statusCode = hop.first,
            contentType = hop.second
        )
        val next = current.resolve(location)?.takeIf { it.isHttps }
            ?: return ResolvedMediaPlaybackProbe(current.toString())
        current = next
    }
    return ResolvedMediaPlaybackProbe(current.toString())
}

/**
 * Resolves up to 5 first-party `https://linux.do/...` redirects (such as `/uploads/short-url/...mp4`)
 * using a non-redirecting HEAD request that attaches `linux.do` cookies strictly on first-party hops
 * and stops as soon as the target leaves `linux.do`. This prevents Stagefright (`MediaMetadataRetriever`,
 * `VideoView`, `MediaPlayer`) from forwarding manual `Cookie` headers across 302 redirects to CDNs.
 */
internal fun resolveSafeMediaPlaybackUrl(rawUrl: String): String =
    resolveSafeMediaPlaybackUrlWithProbe(rawUrl).url

private suspend fun fetchImageBytes(rawUrl: String): ByteArray? {
    val parsed = rawUrl.toHttpUrlOrNull() ?: return null
    if (!parsed.isHttps) return null
    if (isFirstPartyLinuxDoOrigin(parsed)) {
        val webViewBin = runCatching {
            UserApiKeyAuthManager.webViewBinaryFetcher?.invoke(rawUrl)
        }.getOrNull()
        if (webViewBin != null && webViewBin.status in 200..299 && webViewBin.bytes.isNotEmpty() &&
            webViewBin.bytes.size <= MAX_IMAGE_DOWNLOAD_BYTES
        ) {
            return webViewBin.bytes
        }
        // Strict browser-only single-stack isolation: never fall back to OkHttp for first-party
        // linux.do URLs when the WebView binary bridge is active/required.
        if (UserApiKeyAuthManager.requireBrowserTransportOnly || UserApiKeyAuthManager.webViewBinaryFetcher != null) {
            return null
        }
    }

    return runCatching {
        mediaImageClient.newCall(Request.Builder().url(parsed).get().build()).execute().use { resp ->
            if (!resp.isSuccessful) return@use null
            val contentLength = resp.body?.contentLength() ?: -1L
            if (contentLength > MAX_IMAGE_DOWNLOAD_BYTES) return@use null
            val stream = resp.body?.byteStream() ?: return@use null
            stream.use { input ->
                val out = ByteArrayOutputStream()
                val buf = ByteArray(16 * 1024)
                var total = 0
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    total += read
                    if (total > MAX_IMAGE_DOWNLOAD_BYTES) return@use null
                    out.write(buf, 0, read)
                }
                out.toByteArray().takeIf { it.isNotEmpty() }
            }
        }
    }.getOrNull()
}

internal class AndroidAudioPrepareGate {
    var prepareSeq: Long = 0L
        private set
    var preparedUrl: String? = null
        private set

    fun shouldIgnoreTap(url: String, isPreparing: Boolean): Boolean =
        isPreparing && preparedUrl == url

    fun beginPrepare(url: String): Long {
        val seq = ++prepareSeq
        preparedUrl = url
        return seq
    }

    fun isCurrent(seq: Long, url: String): Boolean =
        prepareSeq == seq && preparedUrl == url

    fun invalidate() {
        prepareSeq += 1
        preparedUrl = null
    }
}

internal class AndroidMediaPlayerAudioController(
    private val context: Context
) : PlatformAudioController {
    private val _state = mutableStateOf(AudioPlaybackState())
    override val state: State<AudioPlaybackState> = _state

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val prepareGate = AndroidAudioPrepareGate()
    private var player: MediaPlayer? = null
    private var prepareJob: Job? = null
    private var progressJob: Job? = null

    override fun togglePlayPause(url: String) {
        if (prepareGate.shouldIgnoreTap(url, _state.value.isPreparing)) {
            return
        }
        val current = player
        if (current != null && prepareGate.preparedUrl == url && !_state.value.isPreparing) {
            runCatching {
                if (current.isPlaying) {
                    current.pause()
                    progressJob?.cancel()
                    _state.value = _state.value.copy(
                        isPlaying = false,
                        positionMs = current.currentPosition.toLong()
                    )
                } else {
                    current.start()
                    _state.value = _state.value.copy(isPlaying = true, error = null)
                    startProgressTicker()
                }
            }.onFailure { err ->
                _state.value = _state.value.copy(isPlaying = false, error = err.message ?: "音频播放失败")
            }
            return
        }

        releasePlayerOnly()
        val seq = prepareGate.beginPrepare(url)
        _state.value = AudioPlaybackState(isPreparing = true)
        prepareJob = scope.launch {
            val resolvedUrl = withContext(Dispatchers.IO) { resolveSafeMediaPlaybackUrl(url) }
            if (!isActive || !prepareGate.isCurrent(seq, url)) return@launch
            var created: MediaPlayer? = null
            runCatching {
                val headers = buildMediaHeaders(resolvedUrl)
                val mp = MediaPlayer()
                created = mp
                mp.setAudioAttributes(
                    AudioAttributes.Builder()
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .build()
                )
                mp.setDataSource(context, Uri.parse(resolvedUrl), headers)
                mp.setOnPreparedListener { ready ->
                    if (!prepareGate.isCurrent(seq, url) || player !== ready) {
                        runCatching { ready.release() }
                        return@setOnPreparedListener
                    }
                    runCatching {
                        _state.value = AudioPlaybackState(
                            isPlaying = true,
                            isPreparing = false,
                            positionMs = 0L,
                            durationMs = ready.duration.coerceAtLeast(0).toLong()
                        )
                        ready.start()
                        startProgressTicker()
                    }.onFailure {
                        releasePlayerOnly()
                        _state.value = AudioPlaybackState(error = "无法播放此音频，请点击右侧外部打开")
                    }
                }
                mp.setOnCompletionListener { finished ->
                    if (!prepareGate.isCurrent(seq, url) || player !== finished) return@setOnCompletionListener
                    progressJob?.cancel()
                    val dur = runCatching { finished.duration.coerceAtLeast(0).toLong() }.getOrDefault(_state.value.durationMs)
                    _state.value = _state.value.copy(
                        isPlaying = false,
                        positionMs = dur
                    )
                }
                mp.setOnErrorListener { errored, _, _ ->
                    if (!prepareGate.isCurrent(seq, url) || player !== errored) {
                        runCatching { errored.release() }
                        return@setOnErrorListener true
                    }
                    progressJob?.cancel()
                    runCatching { errored.release() }
                    player = null
                    prepareGate.invalidate()
                    _state.value = AudioPlaybackState(error = "无法播放此音频，请点击右侧外部打开")
                    true
                }
                if (!isActive || !prepareGate.isCurrent(seq, url)) {
                    runCatching { mp.release() }
                    return@launch
                }
                player?.let { old ->
                    runCatching { if (old.isPlaying) old.stop() }
                    runCatching { old.release() }
                }
                player = mp
                mp.prepareAsync()
            }.onFailure { err ->
                val failed = created
                if (failed != null && player === failed) {
                    player = null
                }
                runCatching { failed?.release() }
                if (err is kotlinx.coroutines.CancellationException) {
                    throw err
                }
                if (prepareGate.isCurrent(seq, url)) {
                    prepareGate.invalidate()
                    _state.value = AudioPlaybackState(error = "无法初始化音频播放器")
                }
            }
        }
    }

    override fun seekTo(positionMs: Long) {
        val mp = player ?: return
        runCatching {
            mp.seekTo(positionMs.coerceAtLeast(0L).toInt())
            _state.value = _state.value.copy(positionMs = positionMs.coerceAtLeast(0L))
        }
    }

    private fun startProgressTicker() {
        progressJob?.cancel()
        progressJob = scope.launch {
            while (isActive) {
                val mp = player ?: break
                if (!runCatching { mp.isPlaying }.getOrDefault(false)) break
                val pos = runCatching { mp.currentPosition.toLong() }.getOrDefault(_state.value.positionMs)
                val dur = runCatching { mp.duration.toLong() }.getOrDefault(_state.value.durationMs)
                _state.value = _state.value.copy(
                    isPlaying = true,
                    positionMs = pos.coerceAtLeast(0L),
                    durationMs = dur.coerceAtLeast(0L)
                )
                delay(400L)
            }
        }
    }

    private fun releasePlayerOnly() {
        prepareGate.invalidate()
        prepareJob?.cancel()
        prepareJob = null
        progressJob?.cancel()
        progressJob = null
        player?.let { mp ->
            runCatching { if (mp.isPlaying) mp.stop() }
            runCatching { mp.release() }
        }
        player = null
    }

    override fun release() {
        releasePlayerOnly()
        scope.cancel()
    }
}

@Composable
internal fun AndroidInlineVideoPlayer(
    url: String,
    onOpenExternal: () -> Unit
) {
    var resolvedUrl by remember(url) { mutableStateOf<String?>(null) }
    LaunchedEffect(url) {
        resolvedUrl = withContext(Dispatchers.IO) { resolveSafeMediaPlaybackUrl(url) }
    }
    val playbackUrl = resolvedUrl ?: return
    AndroidView(
        modifier = Modifier.fillMaxSize(),
        factory = { ctx ->
            val container = FrameLayout(ctx).apply {
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
                clipChildren = true
                clipToPadding = true
            }
            var errorDispatched = false
            fun fallbackExternal() {
                if (!errorDispatched) {
                    errorDispatched = true
                    onOpenExternal()
                }
            }
            runCatching {
                val headers = buildMediaHeaders(playbackUrl)
                val videoView = VideoView(ctx).apply {
                    layoutParams = FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                    val controller = MediaController(ctx)
                    controller.setAnchorView(this)
                    setMediaController(controller)
                    setVideoURI(Uri.parse(playbackUrl), headers)
                    setOnPreparedListener { mp ->
                        runCatching {
                            mp.isLooping = false
                            start()
                        }
                    }
                    setOnErrorListener { _, _, _ ->
                        runCatching { stopPlayback() }
                        fallbackExternal()
                        true
                    }
                }
                container.tag = videoView
                container.addView(videoView)
            }.onFailure {
                container.post { fallbackExternal() }
            }
            container
        },
        onRelease = { container ->
            val videoView = container.tag as? VideoView
            container.tag = null
            runCatching { videoView?.stopPlayback() }
            runCatching { container.removeAllViews() }
        }
    )
}

internal fun buildMediaHeaders(rawUrl: String): Map<String, String> = buildMap {
    val parsed = rawUrl.toHttpUrlOrNull()
    // Never default unparseable/non-HTTPS/external hosts to linux.do, and never read CookieManager
    // fallback (which would send Chromium-TLS-bound cf_clearance over Stagefright TLS).
    if (parsed != null && isFirstPartyLinuxDoOrigin(parsed)) {
        val cookies = CookieSentinel.buildSubresourceCookieHeader(
            urlPath = parsed.encodedPath,
            targetHost = "linux.do",
            includeCloudflareCookies = false
        )
        if (cookies.isNotBlank()) put("Cookie", cookies)
        put("Referer", "https://linux.do/")
    }
    UserApiKeyAuthManager.customUserAgent?.takeIf { it.isNotBlank() }?.let {
        put("User-Agent", it)
    }
}

/**
 * Extracts and caches the first keyframe, duration, and aspect ratio for remote `<video>` embeds on Android.
 *
 * - L1 RAM `LruCache` (24 entries) + L2 disk cache (`cacheDir/lindo_video_thumbs`, max 60 entries).
 * - Deduplicates concurrent requests per URL, caps extraction concurrency at 2 dedicated daemon threads,
 *   and caches negative results for 60s so scrolling never hammers stalled or non-video URLs.
 */
internal object AndroidVideoPreviewCache {
    private const val MAX_MEMORY_ENTRIES = 16
    private const val MAX_DISK_ENTRIES = 60
    private const val NEGATIVE_TTL_MS = 60_000L
    private const val EXTRACT_TIMEOUT_MS = 9_000L
    private const val MAX_THUMB_WIDTH = 640
    private const val MAX_THUMB_HEIGHT = 420

    private val memoryCache = LruCache<String, VideoPreviewMetadata>(MAX_MEMORY_ENTRIES)
    private val failedAtMs = ConcurrentHashMap<String, Long>()
    private val inFlight = ConcurrentHashMap<String, CompletableDeferred<VideoPreviewMetadata?>>()
    private val extractionSemaphore = Semaphore(permits = 2)
    private val workerIndex = AtomicInteger(1)
    private val extractorDispatcher = Executors.newFixedThreadPool(2) { runnable ->
        Thread(runnable, "lindo-video-thumb-${workerIndex.getAndIncrement()}").apply { isDaemon = true }
    }.asCoroutineDispatcher()
    private val extractorScope = CoroutineScope(SupervisorJob() + extractorDispatcher)

    suspend fun load(context: Context, rawUrl: String): VideoPreviewMetadata? {
        val url = rawUrl.trim()
        if (url.isEmpty() || isProbableNonVideoPreviewUrl(url)) return null
        synchronized(memoryCache) { memoryCache.get(url) }?.let { return it }

        val now = SystemClock.elapsedRealtime()
        val prevFailedAt = failedAtMs[url]
        if (prevFailedAt != null && now - prevFailedAt < NEGATIVE_TTL_MS) {
            return null
        }

        val existing = inFlight[url]
        if (existing != null) {
            return withTimeoutOrNull(EXTRACT_TIMEOUT_MS) { existing.await() }
        }

        val diskHit = withContext(Dispatchers.IO) { readFromDisk(context, url) }
        if (diskHit != null) {
            synchronized(memoryCache) { memoryCache.put(url, diskHit) }
            failedAtMs.remove(url)
            return diskHit
        }

        val created = CompletableDeferred<VideoPreviewMetadata?>()
        val winner = inFlight.putIfAbsent(url, created)
        if (winner != null) {
            return withTimeoutOrNull(EXTRACT_TIMEOUT_MS) { winner.await() }
        }

        val appContext = context.applicationContext
        val callerActive = coroutineContext.isActive
        if (!callerActive) {
            inFlight.remove(url, created)
            created.complete(null)
            return null
        }

        val enqueuedAtMs = SystemClock.elapsedRealtime()
        extractorScope.launch {
            var result: VideoPreviewMetadata? = null
            try {
                extractionSemaphore.withPermit {
                    if (SystemClock.elapsedRealtime() - enqueuedAtMs < EXTRACT_TIMEOUT_MS) {
                        result = extractAndPersist(appContext, url)
                    }
                }
            } catch (_: Throwable) {
                result = null
            } finally {
                if (result != null) {
                    synchronized(memoryCache) { memoryCache.put(url, result) }
                    failedAtMs.remove(url)
                } else {
                    failedAtMs[url] = SystemClock.elapsedRealtime()
                }
                created.complete(result)
                inFlight.remove(url, created)
            }
        }

        val waited = withTimeoutOrNull(EXTRACT_TIMEOUT_MS) { created.await() }
        if (waited == null && !created.isCompleted) {
            failedAtMs[url] = SystemClock.elapsedRealtime()
        }
        return waited
    }

    private fun extractAndPersist(context: Context, url: String): VideoPreviewMetadata? {
        if (isProbableNonVideoPreviewUrl(url)) return null
        if (LinuxDoRepository.isRateLimitedNow() || LinuxDoRepository.shouldPauseForSiteVerification(url)) {
            return null
        }
        // Strict single-stack isolation: never let automatic scroll-time video preview extraction
        // send non-Chromium OkHttp/Stagefright TLS requests directly to first-party https://linux.do
        // (which carry `_t` without `cf_clearance` and trigger CF 403/429 waves while browsing).
        val parsedInitial = url.toHttpUrlOrNull()
        if (UserApiKeyAuthManager.requireBrowserTransportOnly &&
            parsedInitial != null &&
            isFirstPartyLinuxDoOrigin(parsedInitial)
        ) {
            return null
        }
        val probe = resolveSafeMediaPlaybackUrlWithProbe(url)
        if (!shouldExtractVideoPreviewFromProbe(probe)) return null
        val resolvedUrl = probe.url
        val retriever = MediaMetadataRetriever()
        return try {
            retriever.setDataSource(resolvedUrl, buildMediaHeaders(resolvedUrl))
            val durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                ?.toLongOrNull()
                ?.takeIf { it > 0L }
            val rawW = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull()
            val rawH = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull()
            val rotation = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
            val aspectRatio = if (rawW != null && rawH != null && rawW > 0 && rawH > 0) {
                val (effectiveW, effectiveH) = if (rotation == 90 || rotation == 270) rawH to rawW else rawW to rawH
                (effectiveW.toFloat() / effectiveH.toFloat()).takeIf { it.isFinite() && it > 0.1f }
            } else {
                null
            }

            val bitmap = extractScaledFirstFrame(retriever)
            if (bitmap == null) {
                if (durationMs != null || aspectRatio != null) {
                    VideoPreviewMetadata(thumbnail = null, durationMs = durationMs, aspectRatio = aspectRatio)
                } else {
                    null
                }
            } else {
                val computedRatio = aspectRatio ?: (bitmap.width.toFloat() / bitmap.height.coerceAtLeast(1).toFloat())
                runCatching { writeToDisk(context, url, bitmap, durationMs, computedRatio) }
                VideoPreviewMetadata(
                    thumbnail = bitmap.asImageBitmap(),
                    durationMs = durationMs,
                    aspectRatio = computedRatio
                )
            }
        } catch (_: Throwable) {
            null
        } finally {
            runCatching { retriever.release() }
        }
    }

    private fun ensureSoftwareBitmap(bitmap: Bitmap): Bitmap? {
        if (bitmap.isRecycled || bitmap.width <= 0 || bitmap.height <= 0) return null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && bitmap.config == Bitmap.Config.HARDWARE) {
            val copy = runCatching { bitmap.copy(Bitmap.Config.ARGB_8888, false) }.getOrNull()
            runCatching { bitmap.recycle() }
            return copy?.takeIf { !it.isRecycled && it.width > 0 && it.height > 0 }
        }
        return bitmap
    }

    private fun extractScaledFirstFrame(retriever: MediaMetadataRetriever): Bitmap? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            val scaled = runCatching {
                retriever.getScaledFrameAtTime(
                    0L,
                    MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
                    MAX_THUMB_WIDTH,
                    MAX_THUMB_HEIGHT
                )
            }.getOrNull()?.let(::ensureSoftwareBitmap)
            if (scaled != null) return scaled
        }
        val raw = (runCatching {
            retriever.getFrameAtTime(0L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
        }.getOrNull() ?: runCatching {
            retriever.getFrameAtTime(-1L)
        }.getOrNull())?.let(::ensureSoftwareBitmap) ?: return null

        val w = raw.width
        val h = raw.height
        if (w <= MAX_THUMB_WIDTH && h <= MAX_THUMB_HEIGHT) return raw
        val scale = minOf(MAX_THUMB_WIDTH.toFloat() / w.coerceAtLeast(1), MAX_THUMB_HEIGHT.toFloat() / h.coerceAtLeast(1))
        val targetW = (w * scale).toInt().coerceAtLeast(1)
        val targetH = (h * scale).toInt().coerceAtLeast(1)
        val scaled = Bitmap.createScaledBitmap(raw, targetW, targetH, true)
        if (scaled !== raw) raw.recycle()
        return scaled
    }

    private fun cacheDir(context: Context): File =
        File(context.cacheDir, "lindo_video_thumbs").apply { mkdirs() }

    private fun cacheKey(url: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(url.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }.take(24)
    }

    private fun readFromDisk(context: Context, url: String): VideoPreviewMetadata? {
        return runCatching {
            val dir = cacheDir(context)
            val key = cacheKey(url)
            val jpgFile = File(dir, "$key.jpg")
            if (!jpgFile.isFile || jpgFile.length() <= 0L) return null
            val bitmap = BitmapFactory.decodeFile(jpgFile.absolutePath) ?: return null
            jpgFile.setLastModified(System.currentTimeMillis())
            val metaFile = File(dir, "$key.meta")
            var durationMs: Long? = null
            var aspectRatio: Float? = null
            if (metaFile.isFile) {
                val parts = metaFile.readText().trim().split(',')
                durationMs = parts.getOrNull(0)?.toLongOrNull()?.takeIf { it > 0L }
                aspectRatio = parts.getOrNull(1)?.toFloatOrNull()?.takeIf { it.isFinite() && it > 0.1f }
            }
            VideoPreviewMetadata(
                thumbnail = bitmap.asImageBitmap(),
                durationMs = durationMs,
                aspectRatio = aspectRatio ?: (bitmap.width.toFloat() / bitmap.height.coerceAtLeast(1).toFloat())
            )
        }.getOrNull()
    }

    private fun writeToDisk(
        context: Context,
        url: String,
        bitmap: Bitmap,
        durationMs: Long?,
        aspectRatio: Float?
    ) {
        val dir = cacheDir(context)
        val key = cacheKey(url)
        val tmpJpg = File(dir, "$key.jpg.tmp")
        val targetJpg = File(dir, "$key.jpg")
        try {
            FileOutputStream(tmpJpg).use { out ->
                bitmap.compress(Bitmap.CompressFormat.JPEG, 82, out)
                out.flush()
            }
            if (!tmpJpg.renameTo(targetJpg)) {
                runCatching { targetJpg.delete() }
                if (!tmpJpg.renameTo(targetJpg)) {
                    runCatching { tmpJpg.delete() }
                    return
                }
            }
        } catch (err: Throwable) {
            runCatching { tmpJpg.delete() }
            throw err
        }

        val metaFile = File(dir, "$key.meta")
        metaFile.writeText("${durationMs ?: ""},${aspectRatio ?: ""}")

        val jpgs = dir.listFiles { f -> f.isFile && f.name.endsWith(".jpg") } ?: return
        if (jpgs.size > MAX_DISK_ENTRIES) {
            jpgs.sortedBy { it.lastModified() }
                .take(jpgs.size - MAX_DISK_ENTRIES)
                .forEach { stale ->
                    val prefix = stale.name.removeSuffix(".jpg")
                    runCatching { stale.delete() }
                    runCatching { File(dir, "$prefix.meta").delete() }
                }
        }
    }
}
