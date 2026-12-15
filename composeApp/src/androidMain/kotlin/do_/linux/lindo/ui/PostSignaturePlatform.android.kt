package do_.linux.lindo.ui

import android.annotation.SuppressLint
import android.graphics.Color as AndroidColor
import android.view.MotionEvent
import android.view.ViewGroup
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import coil3.gif.repeatCount
import coil3.request.ImageRequest
import java.io.ByteArrayInputStream

internal actual fun ImageRequest.Builder.configureSignatureAnimation(
    allowAnimated: Boolean
): ImageRequest.Builder = apply {
    repeatCount(if (allowAnimated) -1 else 0)
}

private fun isAllowedSignatureSubresourceUrl(rawUrl: String?): Boolean {
    val url = rawUrl?.trim().orEmpty()
    if (url.startsWith("about:blank", ignoreCase = true) || url.startsWith("data:image/", ignoreCase = true)) {
        return true
    }
    if (!url.startsWith("https://", ignoreCase = true)) return false
    val host = runCatching { android.net.Uri.parse(url).host?.lowercase().orEmpty() }.getOrDefault("")
    if (host.isEmpty() || host == "localhost" || host == "127.0.0.1" || host == "::1") return false
    return true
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

    AndroidView(
        modifier = modifier,
        factory = { context ->
            try {
                WebView(context).apply {
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT
                    )
                    setBackgroundColor(AndroidColor.TRANSPARENT)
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
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(
                            view: WebView?,
                            request: WebResourceRequest?
                        ): Boolean {
                            val target = request?.url?.toString()?.trim().orEmpty()
                            if (target.startsWith("https://", ignoreCase = true) ||
                                target.startsWith("http://", ignoreCase = true)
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
                            if (!isAllowedSignatureSubresourceUrl(reqUrl)) {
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
                        "https://linux.do/",
                        htmlDocument,
                        "text/html",
                        "UTF-8",
                        null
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
            if (wv.tag != htmlDocument) {
                wv.tag = htmlDocument
                wv.loadDataWithBaseURL(
                    "https://linux.do/",
                    htmlDocument,
                    "text/html",
                    "UTF-8",
                    null
                )
            }
        }
    )
}
