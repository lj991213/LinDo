package do_.linux.lindo

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.ContextWrapper
import android.view.ViewGroup
import android.webkit.DownloadListener
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.WebView
import android.widget.EditText
import android.widget.FrameLayout
import do_.linux.lindo.core.diagnostics.DiagnosticCategory
import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import java.util.Collections
import java.util.WeakHashMap

/**
 * Thread-safe, leak-free idempotent release tracker.
 *
 * Prevents double-destroy or post-destroy mutations when Chromium's `onRenderProcessGone`
 * tears down a `WebView` before Compose's `AndroidView.update` or `AndroidView.onRelease`
 * runs on the same view instance (observed under Android 16/17 / HyperOS 4 memory pressure
 * when opening heavy web mini-apps).
 */
internal class IdempotentReleaseRegistry<T : Any> {
    private val released = Collections.newSetFromMap(WeakHashMap<T, Boolean>())

    fun tryClaimRelease(instance: T): Boolean = synchronized(released) {
        released.add(instance)
    }

    fun isReleased(instance: T): Boolean = synchronized(released) {
        released.contains(instance)
    }
}

internal object NativeWebViewReleaseGuard {
    private val registry = IdempotentReleaseRegistry<WebView>()

    fun tryClaimRelease(view: WebView): Boolean = registry.tryClaimRelease(view)

    fun isReleased(view: WebView): Boolean = registry.isReleased(view)
}

internal data class ContextFallbackCreationOutcome<T>(
    val value: T?,
    val usedApplicationContextFallback: Boolean = false,
    val primaryError: Throwable? = null,
    val fallbackError: Throwable? = null
)

/**
 * Instantiates a platform view (e.g. `WebView`) with the preferred Activity context first,
 * falling back to `applicationContext` if Activity resource redirection fails (the Android 16/17
 * `Resources$NotFoundException: failed to redirect ResourcesImpl` / `AndroidRuntimeException`
 * WebView provider regression) instead of crashing `AndroidView.factory`.
 */
internal fun <T> createWithContextFallback(
    hasDistinctFallbackContext: Boolean,
    createPrimary: () -> T,
    createFallback: () -> T
): ContextFallbackCreationOutcome<T> {
    val primaryErr = try {
        return ContextFallbackCreationOutcome(value = createPrimary(), usedApplicationContextFallback = false)
    } catch (t: Throwable) {
        t
    }
    if (!hasDistinctFallbackContext) {
        return ContextFallbackCreationOutcome(
            value = null,
            usedApplicationContextFallback = false,
            primaryError = primaryErr
        )
    }
    return try {
        ContextFallbackCreationOutcome(
            value = createFallback(),
            usedApplicationContextFallback = true,
            primaryError = primaryErr
        )
    } catch (fallbackErr: Throwable) {
        ContextFallbackCreationOutcome(
            value = null,
            usedApplicationContextFallback = true,
            primaryError = primaryErr,
            fallbackError = fallbackErr
        )
    }
}

internal fun createSafeWebView(context: Context, tag: String): ContextFallbackCreationOutcome<WebView> {
    val appCtx = runCatching { context.applicationContext }.getOrNull()
    val hasDistinctAppCtx = appCtx != null && appCtx !== context
    val outcome = createWithContextFallback(
        hasDistinctFallbackContext = hasDistinctAppCtx,
        createPrimary = { WebView(context) },
        createFallback = { WebView(appCtx!!) }
    )
    if (outcome.value != null && outcome.usedApplicationContextFallback) {
        LinDoDiagnosticLogger.warn(
            DiagnosticCategory.SYSTEM,
            tag,
            "WebView Activity-context init failed (${outcome.primaryError?.javaClass?.simpleName}: ${outcome.primaryError?.message.orEmpty().take(120)}); recovered via applicationContext fallback"
        )
    } else if (outcome.value == null) {
        LinDoDiagnosticLogger.error(
            DiagnosticCategory.SYSTEM,
            tag,
            "WebView creation failed on primary (${outcome.primaryError?.javaClass?.simpleName}: ${outcome.primaryError?.message.orEmpty().take(120)}) and fallback (${outcome.fallbackError?.javaClass?.simpleName}: ${outcome.fallbackError?.message.orEmpty().take(120)})"
        )
    }
    return outcome
}

/**
 * Detects the Compose + `AndroidView(WebView)` key-input focus desynchronization crash
 * (`IllegalStateException: KeyEvent can't be processed because this key input node is not active`).
 */
internal fun isComposeWebViewKeyDispatchCrash(err: Throwable): Boolean {
    if (err !is IllegalStateException) return false
    val msg = err.message.orEmpty()
    if (msg.contains("KeyEvent", ignoreCase = true) ||
        msg.contains("key input node", ignoreCase = true) ||
        msg.contains("FocusTarget", ignoreCase = true)
    ) {
        return true
    }
    return err.stackTrace.any { frame ->
        frame.className.startsWith("androidx.compose.ui.input.key.") ||
            frame.className.startsWith("androidx.compose.ui.focus.")
    }
}

/**
 * Isolates a modal `WebView` inside a dedicated `FrameLayout` host under Compose `AndroidView`.
 *
 * - Decouples Compose's rounded-clipped `RenderNode` from Chromium's `AwContents` surface
 *   (mitigating HyperOS 4 / Android 16–17 `libhwui.so` RenderThread `SIGSEGV` crashes).
 * - Tracks applied theme & download-listener state so `AndroidView.update` avoids redundant
 *   per-frame Chromium `WebSettingsCompat` IPC and never touches a released/crashed `WebView`.
 */
internal class ModalWebViewHostContainer(context: Context) : FrameLayout(context) {
    @Volatile
    private var hostedWebView: WebView? = null
    private var lastContainerBgArgb: Int? = null
    private var lastBgArgb: Int? = null
    private var lastDarkening: Boolean? = null
    private var lastDownloadListener: DownloadListener? = null

    init {
        layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )
        clipChildren = true
        clipToPadding = true
    }

    // A fixed, centered child outside the layout viewport cannot be reached by scrolling.
    // Opt in only for account login. Keep the same WebView, document and native touch mapping.
    var fitLoginPage = false
        set(value) {
            if (field != value) {
                field = value
                requestLayout()
            }
        }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
        val page = liveWebView() ?: return
        if (!fitLoginPage || measuredWidth <= 0 || measuredHeight <= 0) {
            page.scaleX = 1f
            page.scaleY = 1f
            page.translationX = 0f
            return
        }
        val density = resources.displayMetrics.density
        // 360 x 713 dp phones gained only 7 dp from the old 720 dp minimum.
        // Leave headroom for a tall panel, its prompt and the bottom controls.
        val height = maxOf(measuredHeight, kotlin.math.ceil(864f * density).toInt())
        // Limit landscape width to avoid a desktop breakpoint and an oversized backing store.
        val width = (measuredWidth.toFloat() * height / measuredHeight)
            .coerceIn(432f * density, 560f * density).toInt()
        val scale = minOf(1f, measuredWidth.toFloat() / width, measuredHeight.toFloat() / height)
        page.measure(
            MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(height, MeasureSpec.EXACTLY)
        )
        page.pivotX = 0f
        page.pivotY = 0f
        page.scaleX = scale
        page.scaleY = scale
        page.translationX = (measuredWidth - width * scale) / 2f
    }

    fun attachWebView(
        view: WebView,
        backgroundArgb: Int,
        darkeningEnabled: Boolean,
        downloadListener: DownloadListener?
    ) {
        hostedWebView = view
        lastContainerBgArgb = backgroundArgb
        lastBgArgb = backgroundArgb
        lastDarkening = darkeningEnabled
        lastDownloadListener = downloadListener
        runCatching { setBackgroundColor(backgroundArgb) }
        if (view.parent !== this) {
            runCatching { (view.parent as? ViewGroup)?.removeView(view) }
            removeAllViews()
            addView(
                view,
                LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            )
        }
    }

    fun liveWebView(): WebView? {
        val current = hostedWebView ?: return null
        if (NativeWebViewReleaseGuard.isReleased(current)) {
            hostedWebView = null
            return null
        }
        return current
    }

    fun syncIfNeeded(
        backgroundArgb: Int,
        darkeningEnabled: Boolean,
        downloadListener: DownloadListener?,
        applyTheme: (WebView, Int, Boolean) -> Unit
    ) {
        if (lastContainerBgArgb != backgroundArgb) {
            lastContainerBgArgb = backgroundArgb
            runCatching { setBackgroundColor(backgroundArgb) }
        }
        val view = liveWebView() ?: return
        if (lastBgArgb != backgroundArgb || lastDarkening != darkeningEnabled) {
            lastBgArgb = backgroundArgb
            lastDarkening = darkeningEnabled
            applyTheme(view, backgroundArgb, darkeningEnabled)
        }
        if (downloadListener != null && downloadListener !== lastDownloadListener) {
            lastDownloadListener = downloadListener
            runCatching { view.setDownloadListener(downloadListener) }
        }
    }

    fun detachAndClearWebView(expected: WebView? = null): WebView? {
        val current = hostedWebView ?: return null
        if (expected != null && current !== expected) return null
        hostedWebView = null
        lastDownloadListener = null
        runCatching { removeView(current) }
        return current
    }
}

internal fun findLiveActivity(context: Context?): Activity? {
    var cur = context
    var hops = 0
    while (cur is ContextWrapper && hops < 16) {
        if (cur is Activity) {
            return cur.takeUnless { it.isFinishing || it.isDestroyed }
        }
        cur = cur.baseContext
        hops++
    }
    return (cur as? Activity)?.takeUnless { it.isFinishing || it.isDestroyed }
}

/**
 * Safely presents or cancels JavaScript modal dialogs (`alert` / `confirm` / `prompt` / `beforeunload`)
 * invoked by web mini-apps so `WindowManager.BadTokenException` or leaked `JsResult` handles can
 * never crash the host Activity (including when the WebView fell back to `applicationContext`).
 */
internal class SafeModalJsDialogPresenter(
    private val hostContextProvider: () -> Context?
) {
    private var activeDialog: AlertDialog? = null

    fun dismissActive() {
        val dialog = activeDialog
        activeDialog = null
        runCatching { dialog?.dismiss() }
    }

    fun showAlert(message: String?, result: JsResult?): Boolean {
        if (result == null) return true
        val activity = findLiveActivity(hostContextProvider())
        if (activity == null) {
            runCatching { result.confirm() }
            return true
        }
        dismissActive()
        var settled = false
        fun settleConfirm() {
            if (!settled) {
                settled = true
                runCatching { result.confirm() }
            }
        }
        val shown = runCatching {
            val dlg = AlertDialog.Builder(activity)
                .setMessage(message.orEmpty())
                .setPositiveButton("确定") { _, _ -> settleConfirm() }
                .setOnCancelListener { settleConfirm() }
                .setOnDismissListener {
                    if (activeDialog === it) activeDialog = null
                    settleConfirm()
                }
                .create()
            activeDialog = dlg
            dlg.show()
            true
        }.getOrDefault(false)
        if (!shown) {
            activeDialog = null
            settleConfirm()
        }
        return true
    }

    fun showConfirm(message: String?, result: JsResult?): Boolean {
        if (result == null) return true
        val activity = findLiveActivity(hostContextProvider())
        if (activity == null) {
            runCatching { result.cancel() }
            return true
        }
        dismissActive()
        var settled = false
        fun settle(confirmed: Boolean) {
            if (!settled) {
                settled = true
                runCatching { if (confirmed) result.confirm() else result.cancel() }
            }
        }
        val shown = runCatching {
            val dlg = AlertDialog.Builder(activity)
                .setMessage(message.orEmpty())
                .setPositiveButton("确定") { _, _ -> settle(true) }
                .setNegativeButton("取消") { _, _ -> settle(false) }
                .setOnCancelListener { settle(false) }
                .setOnDismissListener {
                    if (activeDialog === it) activeDialog = null
                    settle(false)
                }
                .create()
            activeDialog = dlg
            dlg.show()
            true
        }.getOrDefault(false)
        if (!shown) {
            activeDialog = null
            settle(false)
        }
        return true
    }

    fun showPrompt(message: String?, defaultValue: String?, result: JsPromptResult?): Boolean {
        if (result == null) return true
        val activity = findLiveActivity(hostContextProvider())
        if (activity == null) {
            runCatching { result.cancel() }
            return true
        }
        dismissActive()
        var settled = false
        fun settleConfirm(value: String) {
            if (!settled) {
                settled = true
                runCatching { result.confirm(value) }
            }
        }
        fun settleCancel() {
            if (!settled) {
                settled = true
                runCatching { result.cancel() }
            }
        }
        val shown = runCatching {
            val input = EditText(activity).apply {
                setText(defaultValue.orEmpty())
                setSelection(text?.length ?: 0)
            }
            val dlg = AlertDialog.Builder(activity)
                .setMessage(message.orEmpty())
                .setView(input)
                .setPositiveButton("确定") { _, _ -> settleConfirm(input.text?.toString().orEmpty()) }
                .setNegativeButton("取消") { _, _ -> settleCancel() }
                .setOnCancelListener { settleCancel() }
                .setOnDismissListener {
                    if (activeDialog === it) activeDialog = null
                    settleCancel()
                }
                .create()
            activeDialog = dlg
            dlg.show()
            true
        }.getOrDefault(false)
        if (!shown) {
            activeDialog = null
            settleCancel()
        }
        return true
    }

    fun handleBeforeUnload(result: JsResult?): Boolean {
        runCatching { result?.confirm() }
        return true
    }
}
