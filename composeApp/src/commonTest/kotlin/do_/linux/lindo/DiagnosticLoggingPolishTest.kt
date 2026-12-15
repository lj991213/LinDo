package do_.linux.lindo

import do_.linux.lindo.core.diagnostics.DiagnosticCategory
import do_.linux.lindo.core.diagnostics.LinDoDiagnosticLogger
import do_.linux.lindo.ui.buildLinDoUiStateSnapshot
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class DiagnosticLoggingPolishTest {

    @BeforeTest
    fun setUp() {
        LinDoDiagnosticLogger.resetForTest()
    }

    @AfterTest
    fun tearDown() {
        LinDoDiagnosticLogger.resetForTest()
    }

    @Test
    fun formatCrashStackTraceFoldsFrameworkFramesAndAlwaysPreservesCausedByChain() {
        val rootCause = IllegalStateException("root cause verify failure at ComposerSheet")
        rootCause.stackTrace = Array(20) { idx ->
            StackTraceElement("do_.linux.lindo.ui.ComposerSheetKt", "step$idx", "ComposerSheet.kt", 100 + idx)
        }
        val midCause = RuntimeException("mid wrapper", rootCause)
        midCause.stackTrace = Array(30) { idx ->
            StackTraceElement("androidx.compose.runtime.ComposerImpl", "recompose$idx", "Composer.kt", 200 + idx)
        }
        val outer = IllegalStateException("outer compose crash", midCause)
        val outerFrames = ArrayList<StackTraceElement>()
        repeat(6) { idx ->
            outerFrames.add(StackTraceElement("do_.linux.lindo.ui.LinDoAppKt", "frame$idx", "LinDoApp.kt", 50 + idx))
        }
        repeat(45) { idx ->
            outerFrames.add(StackTraceElement("androidx.compose.ui.node.LayoutNode", "measure$idx", "LayoutNode.kt", 300 + idx))
        }
        repeat(10) { idx ->
            outerFrames.add(StackTraceElement("android.view.ViewRootImpl", "performTraversals$idx", "ViewRootImpl.java", 400 + idx))
        }
        outer.stackTrace = outerFrames.toTypedArray()

        val formatted = LinDoDiagnosticLogger.formatCrashStackTrace(outer, maxChars = 2_400)
        assertTrue(formatted.length <= 2_400, "Formatted trace must stay within maxChars budget")
        assertTrue(formatted.contains("framework frames folded"), "Repetitive Compose/Android framework frames should fold")
        assertTrue(formatted.contains("Caused by: java.lang.RuntimeException: mid wrapper"))
        assertTrue(formatted.contains("Caused by: java.lang.IllegalStateException: root cause verify failure at ComposerSheet"))
        assertTrue(formatted.contains("ComposerSheetKt.step0"))
    }

    @Test
    fun uncaughtCrashSnapshotsPreCrashBreadcrumbsAndExportIncludesUiState() {
        LinDoDiagnosticLogger.recordBreadcrumb("UI", "tab=HOME")
        LinDoDiagnosticLogger.recordBreadcrumb("Nav", "openTopic(topicId=3328943, cacheHit=false)")
        LinDoDiagnosticLogger.recordBreadcrumb("UI", "composer=REPLY")
        LinDoDiagnosticLogger.uiStateSnapshotProvider = {
            "style=lightweight, dark=true, anim=false, compact=true, pinned=3"
        }

        LinDoDiagnosticLogger.recordUncaughtCrash(
            thread = Thread.currentThread(),
            throwable = RuntimeException("simulated boom")
        )

        val entries = LinDoDiagnosticLogger.snapshotEntries(DiagnosticCategory.CRASH)
        assertTrue(entries.size == 1)
        val crashDetail = entries.single().detail.orEmpty()
        assertTrue(crashDetail.contains("recent_breadcrumbs (last 3):"))
        assertTrue(crashDetail.contains("[UI] tab=HOME"))
        assertTrue(crashDetail.contains("[Nav] openTopic(topicId=3328943, cacheHit=false)"))
        assertTrue(crashDetail.contains("[UI] composer=REPLY"))

        val report = LinDoDiagnosticLogger.buildExportReport()
        assertTrue(report.contains("UiState      : style=lightweight, dark=true, anim=false, compact=true, pinned=3"))
        assertTrue(buildLinDoUiStateSnapshot().contains("style="))
    }

    @Test
    fun exportReportFoldsConsecutiveDuplicatesPreservesDistinctDetailsAndNeverFoldsFatal() {
        LinDoDiagnosticLogger.warn(DiagnosticCategory.NETWORK, "Bridge", "Transient timeout")
        LinDoDiagnosticLogger.warn(DiagnosticCategory.NETWORK, "Bridge", "Transient timeout")
        LinDoDiagnosticLogger.warn(DiagnosticCategory.NETWORK, "Bridge", "Transient timeout")
        // Same summary, distinct details -> must NOT fold into one
        LinDoDiagnosticLogger.warn(DiagnosticCategory.NETWORK, "Bridge", "HTTP 502", detail = "ray=aaa")
        LinDoDiagnosticLogger.warn(DiagnosticCategory.NETWORK, "Bridge", "HTTP 502", detail = "ray=bbb")
        // Consecutive FATAL crashes must NEVER be folded
        LinDoDiagnosticLogger.recordUncaughtCrash(Thread.currentThread(), RuntimeException("fatal-one"))
        LinDoDiagnosticLogger.recordUncaughtCrash(Thread.currentThread(), RuntimeException("fatal-one"))

        val report = LinDoDiagnosticLogger.buildExportReport()
        assertTrue(report.contains("[WARN] [NETWORK] [Bridge] Transient timeout (×3)"))
        assertTrue(report.contains("ray=aaa"))
        assertTrue(report.contains("ray=bbb"))
        val fatalLines = report.lines().filter { it.contains("[FATAL] [CRASH] [UncaughtException]") }
        assertTrue(fatalLines.size == 2, "Expected 2 separate FATAL crash entries, got ${fatalLines.size}")
        assertTrue(fatalLines.none { it.contains("(×2)") }, "FATAL crashes must never be folded")
    }

    @Test
    fun webViewTurnstileConsoleAndCloudflarePatNoiseFiltersTargetOnlyBenignNoise() {
        // Turnstile anti-DevTools console probes -> filtered
        assertTrue(
            LinDoDiagnosticLogger.isNoisyWebViewConsoleError(
                "challenges.cloudflare.com",
                "%c%d font-size:0;color:transparent NaN"
            )
        )
        assertTrue(
            LinDoDiagnosticLogger.isNoisyWebViewConsoleError(
                "challenges.cloudflare.com",
                "%c%o font-size:0;color:transparent [object Object]"
            )
        )
        assertTrue(
            LinDoDiagnosticLogger.isNoisyWebViewConsoleError(
                "inline",
                "%c%d font-size:0;color:transparent"
            )
        )
        // Genuine JS errors -> preserved
        assertFalse(
            LinDoDiagnosticLogger.isNoisyWebViewConsoleError(
                "challenges.cloudflare.com",
                "TypeError: Cannot read properties of undefined (reading 'render')"
            )
        )
        assertFalse(
            LinDoDiagnosticLogger.isNoisyWebViewConsoleError(
                "linux.do",
                "Uncaught SyntaxError: Unexpected token '<'"
            )
        )

        // Cloudflare PAT 401 subresource -> filtered
        assertTrue(
            LinDoDiagnosticLogger.isBenignModalHttpError(
                host = "challenges.cloudflare.com",
                path = "/cdn-cgi/challenge-platform/h/b/pat/9abc123",
                statusCode = 401,
                isMainFrame = false
            )
        )
        // Benign favicon / sourcemap 404 subresource -> filtered
        assertTrue(
            LinDoDiagnosticLogger.isBenignModalHttpError(
                host = "linux.do",
                path = "/favicon.ico",
                statusCode = 404,
                isMainFrame = false
            )
        )
        assertTrue(
            LinDoDiagnosticLogger.isBenignModalHttpError(
                host = "linux.do",
                path = "/assets/app.js.map",
                statusCode = 404,
                isMainFrame = false
            )
        )
        // Real errors / main-frame errors -> preserved
        assertFalse(
            LinDoDiagnosticLogger.isBenignModalHttpError(
                host = "challenges.cloudflare.com",
                path = "/cdn-cgi/challenge-platform/h/b/pat/9abc123",
                statusCode = 401,
                isMainFrame = true
            )
        )
        assertFalse(
            LinDoDiagnosticLogger.isBenignModalHttpError(
                host = "challenges.cloudflare.com",
                path = "/cdn-cgi/challenge-platform/h/b/orchestrate/chl_api/v1",
                statusCode = 403,
                isMainFrame = false
            )
        )
        assertFalse(
            LinDoDiagnosticLogger.isBenignModalHttpError(
                host = "linux.do",
                path = "/session/csrf.json",
                statusCode = 500,
                isMainFrame = false
            )
        )
        // Report-Only CSP warnings are noisy telemetry and must be filtered cleanly
        assertTrue(
            LinDoDiagnosticLogger.isNoisyWebViewConsoleError(
                "linux.do",
                "[Report Only] Refused to load the script because it violates CSP"
            )
        )
    }

    @Test
    fun telemetryPathKeepsSafePaginationQueryAndReportIncludesMediaAndDetailedGuardState() {
        val topPage0 = LinDoDiagnosticLogger.normalizePathForTelemetry(
            "https://linux.do/top.json?period=daily&q=secretQuery&token=abc123"
        )
        val topPage1 = LinDoDiagnosticLogger.normalizePathForTelemetry(
            "https://linux.do/top.json?period=daily&page=1&order=views"
        )
        assertTrue(topPage0 == "/top.json?period=daily", "Expected safe period preserved & secrets stripped, got $topPage0")
        assertTrue(topPage1 == "/top.json?period=daily&page=1&order=views", "Expected page & order preserved, got $topPage1")

        LinDoDiagnosticLogger.recordMediaObservation(200, 120L, "okhttp_tlsbridge")
        LinDoDiagnosticLogger.recordMediaObservation(429, 85L, "wv_bin")
        val report = LinDoDiagnosticLogger.buildExportReport()
        assertTrue(report.contains("Media(60s)   : total=2 (2xx=1, 429=1, 403=0, err=0"))
        assertTrue(report.contains("okhttp_tlsbridgex1"))
        assertTrue(report.contains("wv_binx1"))
        assertTrue(report.contains("Guard State  : rateLimited="))
        assertTrue(report.contains("serverWait="))
        assertTrue(report.contains("cf429Backoff="))
        assertTrue(report.contains("cf429Hits="))
        assertTrue(report.contains("verifyAttention="))
    }
}
