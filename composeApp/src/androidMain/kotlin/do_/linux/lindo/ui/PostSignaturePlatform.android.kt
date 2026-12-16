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
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import coil3.gif.repeatCount
import coil3.request.ImageRequest
import java.io.ByteArrayInputStream

private const val SIGNATURE_SAFE_HTTPS_BASE_URL = "https://appassets.androidplatform.net/"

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

internal actual fun ImageRequest.Builder.configureSignatureAnimation(
    allowAnimated: Boolean
): ImageRequest.Builder = apply {
    repeatCount(if (allowAnimated) -1 else 0)
}

@SuppressLint("ClickableViewAccessibility")
@Composable
internal actual fun PlatformAnimatedSvgSignatureBox(
    htmlDocument: String,
    isDark: Boolean,
    primaryLinkUrl: String?,
    onOpenLink: (String) -> Unit,
    fallbackContent: @Composable () -> Unit,
    modifier: Modifier
) {
    var webViewFailed by remember(htmlDocument) { mutableStateOf(false) }
    var webViewReady by remember(htmlDocument) { mutableStateOf(false) }
    val latestOnOpenLink by rememberUpdatedState(onOpenLink)
    val latestLink by rememberUpdatedState(primaryLinkUrl)

    if (webViewFailed) {
        fallbackContent()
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
                .alpha(if (webViewReady) 1f else 0f),
            factory = { context ->
                try {
                    WebView(context).apply {
                        layoutParams = ViewGroup.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        )
                        setBackgroundColor(AndroidColor.TRANSPARENT)
                        setLayerType(android.view.View.LAYER_TYPE_HARDWARE, null)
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
                        fun degradeToFallback(targetView: WebView?) {
                            targetView?.post {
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
                                if (!isAllowedSignatureWebViewRequestUrl(reqUrl, isForMainFrame = isMainFrame)) {
                                    if (isMainFrame) {
                                        degradeToFallback(view)
                                        return WebResourceResponse(
                                            "text/html",
                                            "UTF-8",
                                            200,
                                            "OK",
                                            emptyMap(),
                                            ByteArrayInputStream(ByteArray(0))
                                        )
                                    }
                                    return WebResourceResponse(
                                        "text/plain",
                                        "UTF-8",
                                        403,
                                        "Blocked",
                                        emptyMap(),
                                        ByteArrayInputStream(ByteArray(0))
                                    )
                                }
                                return super.shouldInterceptRequest(view, request)
                            }

                            override fun onPageFinished(view: WebView?, url: String?) {
                                super.onPageFinished(view, url)
                                if (!webViewFailed && !url.equals("about:blank", ignoreCase = true)) {
                                    webViewReady = true
                                }
                            }

                            override fun onReceivedError(
                                view: WebView?,
                                request: WebResourceRequest?,
                                error: WebResourceError?
                            ) {
                                super.onReceivedError(view, request, error)
                                degradeToFallback(view)
                            }

                            override fun onReceivedHttpError(
                                view: WebView?,
                                request: WebResourceRequest?,
                                errorResponse: WebResourceResponse?
                            ) {
                                super.onReceivedHttpError(view, request, errorResponse)
                                if ((errorResponse?.statusCode ?: 0) >= 400) {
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
                        tag = htmlDocument
                        loadDataWithBaseURL(
                            SIGNATURE_SAFE_HTTPS_BASE_URL,
                            htmlDocument,
                            "text/html",
                            "UTF-8",
                            "about:blank"
                        )
                        webViewRef = this
                    }
                } catch (_: Throwable) {
                    webViewFailed = true
                    android.widget.FrameLayout(context)
                }
            },
            update = { view ->
                val wv = view as? WebView ?: return@AndroidView
                applySignatureWebViewColorScheme(wv, isDark)
                if (wv.tag != htmlDocument) {
                    wv.tag = htmlDocument
                    webViewReady = false
                    wv.loadDataWithBaseURL(
                        SIGNATURE_SAFE_HTTPS_BASE_URL,
                        htmlDocument,
                        "text/html",
                        "UTF-8",
                        "about:blank"
                    )
                }
            }
        )
    }
}
