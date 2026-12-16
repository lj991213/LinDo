package do_.linux.lindo.ui

import android.annotation.SuppressLint
import android.graphics.Color as AndroidColor
import android.os.Build
import android.view.MotionEvent
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import coil3.Image
import coil3.ImageLoader
import coil3.SingletonImageLoader
import coil3.decode.DecodeResult
import coil3.decode.Decoder
import coil3.fetch.SourceFetchResult
import coil3.request.Options
import coil3.svg.SvgDecoder
import kotlin.io.encoding.Base64
import coil3.gif.repeatCount
import coil3.request.ImageRequest
import java.io.ByteArrayInputStream

// Served entirely by shouldInterceptRequest. No remote navigation or ambiguous about:blank history URL.
internal const val SIGNATURE_DOCUMENT_URL = "https://appassets.androidplatform.net/lindo/signature.html"

internal fun isSignatureDocument(url: String?, mainFrame: Boolean): Boolean =
    mainFrame && url == SIGNATURE_DOCUMENT_URL

internal fun signatureLoadFailed(url: String?, mainFrame: Boolean): Boolean =
    mainFrame || (url != null && isLikelySvgSignatureUrl(url) && isAllowedSignatureWebViewRequestUrl(url, false))

private val svgRoot = Regex("""^\s*(?:<\?xml[^>]*>\s*)?(?:<!--.*?-->\s*)*+(?:<!DOCTYPE\s+svg[^>]*>\s*)?<svg(?:\s|>)""", RegexOption.DOT_MATCHES_ALL)

// The placeholder uses Coil. Let Chromium animate the original SVG bytes when available,
// without another request or reusing Coil's decoded first frame.
internal fun cachedSignatureSvg(file: java.io.File): ByteArray? {
    if (file.length() !in 1L..MAX_SIGNATURE_BYTES) return null
    val bytes = file.readBytes()
    val header = bytes.decodeToString(endIndex = minOf(1024, bytes.size))
    return bytes.takeIf { svgRoot.containsMatchIn(header.removePrefix("\uFEFF")) }
}

private fun applySignatureWebViewColorScheme(webView: WebView, isDark: Boolean) {
    runCatching {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            // Keep algorithmic raster inversion OFF; `<meta name="color-scheme">` + CSS `color-scheme`
            // drives `@media (prefers-color-scheme)` inside adaptive SVGs natively without mangling light PNGs.
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(webView.settings, false)
        } else if (WebViewFeature.isFeatureSupported(WebViewFeature.FORCE_DARK)) {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.FORCE_DARK_STRATEGY)) {
                @Suppress("DEPRECATION")
                WebSettingsCompat.setForceDarkStrategy(
                    webView.settings,
                    WebSettingsCompat.DARK_STRATEGY_WEB_THEME_DARKENING_ONLY
                )
            }
            @Suppress("DEPRECATION")
            WebSettingsCompat.setForceDark(
                webView.settings,
                if (isDark) WebSettingsCompat.FORCE_DARK_ON else WebSettingsCompat.FORCE_DARK_OFF
            )
        }
    }
}

private const val MAX_SIGNATURE_BYTES = 2_097_152L

internal fun animatedSignatureDataUrl(source: okio.BufferedSource): String? {
    val peek = source.peek()
    if (peek.request(MAX_SIGNATURE_BYTES + 1)) return null
    val bytes = peek.readByteArray()
    val xml = bytes.decodeToString()
    if (!svgRoot.containsMatchIn(xml.removePrefix("\uFEFF")) || !hasSignatureAnimation(xml)) return null
    return "data:image/svg+xml;base64," + Base64.encode(bytes)
}

private class AnimatedSignatureImage(
    private val placeholder: Image,
    override val svgDataUrl: String
) : Image by placeholder, SignatureSvgSource {
    override val size: Long get() = placeholder.size + svgDataUrl.length * 2L
}

// Only inspect responses Coil itself recognises as SVG. This works on a cold
// cache, on extensionless image endpoints and with the protected forum bridge.
private object SignatureDecoderFactory : Decoder.Factory {
    private val svg = SvgDecoder.Factory()

    override fun create(result: SourceFetchResult, options: Options, imageLoader: ImageLoader): Decoder? {
        val decoder = svg.create(result, options, imageLoader) ?: return null
        return Decoder {
            val dataUrl = animatedSignatureDataUrl(result.source.source())
            val decoded = decoder.decode() ?: return@Decoder null
            if (dataUrl == null) decoded
            else DecodeResult(AnimatedSignatureImage(decoded.image, dataUrl), decoded.isSampled)
        }
    }
}

internal actual fun ImageRequest.Builder.configureSignatureAnimation(
    allowAnimated: Boolean
): ImageRequest.Builder = apply {
    repeatCount(if (allowAnimated) -1 else 0)
    if (allowAnimated) {
        memoryCacheKeyExtra("lindo-signature", "animated")
        decoderFactory(SignatureDecoderFactory)
    }
}

@Composable
internal actual fun PlatformAnimatedSvgSignatureBox(
    htmlDocument: String,
    isDark: Boolean,
    primaryLinkUrl: String?,
    onOpenLink: (String) -> Unit,
    onAnimationFailed: () -> Unit,
    fallbackContent: @Composable () -> Unit,
    modifier: Modifier
) {
    key(htmlDocument) {
        AnimatedSignatureDocument(htmlDocument, isDark, primaryLinkUrl, onOpenLink, onAnimationFailed, fallbackContent, modifier)
    }
}

@SuppressLint("ClickableViewAccessibility")
@Composable
private fun AnimatedSignatureDocument(
    htmlDocument: String,
    isDark: Boolean,
    primaryLinkUrl: String?,
    onOpenLink: (String) -> Unit,
    onAnimationFailed: () -> Unit,
    fallbackContent: @Composable () -> Unit,
    modifier: Modifier
) {
    var webViewFailed by remember { mutableStateOf(false) }
    var webViewReady by remember { mutableStateOf(false) }
    val latestOnOpenLink by rememberUpdatedState(onOpenLink)
    val latestLink by rememberUpdatedState(primaryLinkUrl)

    if (webViewFailed) {
        LaunchedEffect(Unit) { onAnimationFailed() }
        return
    }

    var webViewRef by remember { mutableStateOf<WebView?>(null) }

    DisposableEffect(Unit) {
        onDispose {
            val wv = webViewRef
            webViewRef = null
            if (wv != null) {
                runCatching {
                    wv.stopLoading()
                    wv.onPause()
                    (wv.parent as? ViewGroup)?.removeView(wv)
                    wv.removeAllViews()
                    wv.destroy()
                }
            }
        }
    }

    Box(modifier = modifier) {
        if (!webViewReady) {
            fallbackContent()
        }
        AndroidView(
            modifier = Modifier
                .fillMaxWidth()
                .height(60.dp),
            factory = { context ->
                try {
                    WebView(context).apply {
                        layoutParams = ViewGroup.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        )
                        setBackgroundColor(AndroidColor.TRANSPARENT)
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            runCatching {
                                setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_WAIVED, true)
                            }
                        }
                        isVerticalScrollBarEnabled = false
                        isHorizontalScrollBarEnabled = false
                        overScrollMode = WebView.OVER_SCROLL_NEVER
                        isFocusable = false
                        isFocusableInTouchMode = false
                        settings.apply {
                            javaScriptEnabled = false
                            allowFileAccess = false
                            allowContentAccess = false
                            setSupportZoom(false)
                            builtInZoomControls = false
                            displayZoomControls = false
                            domStorageEnabled = false
                            databaseEnabled = false
                            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                            cacheMode = WebSettings.LOAD_CACHE_ELSE_NETWORK
                            loadsImagesAutomatically = true
                        }
                        applySignatureWebViewColorScheme(this, isDark)
                        val appContext = context.applicationContext
                        fun degradeToFallback(targetView: WebView?) {
                            targetView?.post {
                                if (webViewRef !== targetView) return@post
                                runCatching { targetView.stopLoading() }
                                webViewReady = false
                                webViewFailed = true
                            } ?: run {
                                webViewReady = false
                                webViewFailed = true
                            }
                        }
                        webViewClient = object : WebViewClient() {
                            override fun shouldOverrideUrlLoading(
                                view: WebView?,
                                request: WebResourceRequest?
                            ): Boolean {
                                val target = request?.url?.toString()?.trim().orEmpty()
                                if (isSignatureDocument(target, request?.isForMainFrame == true)) return false
                                if ((target.startsWith("https://", ignoreCase = true) ||
                                        target.startsWith("http://", ignoreCase = true)) &&
                                    !isDirectSignatureImageAssetHref(target)
                                ) {
                                    latestOnOpenLink(target)
                                }
                                return true
                            }

                            override fun shouldInterceptRequest(
                                view: WebView?,
                                request: WebResourceRequest?
                            ): WebResourceResponse? {
                                val reqUrl = request?.url?.toString()
                                val isMainFrame = request?.isForMainFrame == true
                                if (isSignatureDocument(reqUrl, isMainFrame)) {
                                    return WebResourceResponse(
                                        "text/html", "UTF-8", 200, "OK",
                                        mapOf(
                                            "Cache-Control" to "no-store",
                                            "Content-Security-Policy" to
                                                "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; base-uri 'none'"
                                        ),
                                        ByteArrayInputStream(htmlDocument.encodeToByteArray())
                                    )
                                }
                                if (isMainFrame || !isAllowedSignatureWebViewRequestUrl(reqUrl, false)) {
                                    if (isMainFrame) degradeToFallback(view)
                                    return WebResourceResponse(
                                        "text/plain", "UTF-8", 403, "Blocked",
                                        emptyMap(), ByteArrayInputStream(ByteArray(0))
                                    )
                                }
                                if (reqUrl != null && isLikelySvgSignatureUrl(reqUrl)) {
                                    // This callback runs off the UI thread. Keep the existing HTTPS
                                    // path for a cold cache, failed disk read or non-SVG response.
                                    val svg = runCatching {
                                        SingletonImageLoader.get(appContext).diskCache
                                            ?.openSnapshot(reqUrl.substringBefore('#'))
                                            ?.use { cachedSignatureSvg(it.data.toFile()) }
                                    }.getOrNull()
                                    if (svg != null) {
                                        return WebResourceResponse("image/svg+xml", null, ByteArrayInputStream(svg))
                                    }
                                }
                                return super.shouldInterceptRequest(view, request)
                            }

                            override fun onPageFinished(view: WebView?, url: String?) {
                                super.onPageFinished(view, url)
                                if (!webViewFailed && url == SIGNATURE_DOCUMENT_URL) {
                                    webViewReady = true
                                }
                            }

                            override fun onReceivedError(
                                view: WebView?,
                                request: WebResourceRequest?,
                                error: WebResourceError?
                            ) {
                                super.onReceivedError(view, request, error)
                                // Android reports failures of unrelated subresources (e.g. favicon)
                                // here as well. They must not permanently freeze a valid animation.
                                if (signatureLoadFailed(request?.url?.toString(), request?.isForMainFrame == true)) {
                                    degradeToFallback(view)
                                }
                            }

                            override fun onReceivedHttpError(
                                view: WebView?,
                                request: WebResourceRequest?,
                                errorResponse: WebResourceResponse?
                            ) {
                                super.onReceivedHttpError(view, request, errorResponse)
                                if ((errorResponse?.statusCode ?: 0) >= 400 &&
                                    signatureLoadFailed(request?.url?.toString(), request?.isForMainFrame == true)
                                ) {
                                    degradeToFallback(view)
                                }
                            }

                            override fun onRenderProcessGone(
                                view: WebView?,
                                detail: RenderProcessGoneDetail?
                            ): Boolean {
                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                                    runCatching {
                                        (view?.parent as? ViewGroup)?.removeView(view)
                                        view?.destroy()
                                    }
                                }
                                if (webViewRef === view) {
                                    webViewRef = null
                                }
                                webViewReady = false
                                webViewFailed = true
                                return true
                            }
                        }
                        setOnTouchListener { _, event ->
                            if (event.action == MotionEvent.ACTION_UP && !latestLink.isNullOrBlank()) {
                                latestOnOpenLink(latestLink!!)
                                true
                            } else {
                                event.action == MotionEvent.ACTION_MOVE
                            }
                        }
                        webViewRef = this
                        loadUrl(SIGNATURE_DOCUMENT_URL)
                    }
                } catch (_: Throwable) {
                    webViewFailed = true
                    android.widget.FrameLayout(context)
                }
            },
            update = { view ->
                val wv = view as? WebView ?: return@AndroidView
                applySignatureWebViewColorScheme(wv, isDark)
            }
        )
    }
}
