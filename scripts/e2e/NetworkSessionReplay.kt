// Standalone JVM runner, compiled against testDebugUnitTest. Only synthetic identities.
// The driver replaces Android's WebView callback with Chromium over a private TLS link.
package do_.linux.lindo

import do_.linux.lindo.core.connect.ConsolidatedTimingBatch
import do_.linux.lindo.core.network.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import java.net.URLEncoder

private val repo = LinuxDoRepository
private val auth = UserApiKeyAuthManager
private val input = System.`in`.bufferedReader()
private val policy = AndroidVerificationEnginePolicy

@Synchronized private fun ask(kind: String, arg: String, value: String = ""): JsonObject {
    println("LAB " + buildJsonArray { add(kind); add(arg); add(value) })
    return Json.parseToJsonElement(checkNotNull(input.readLine())).jsonObject
}

private fun stage(name: String, profile: String) { ask("stage", name, profile) }
private fun login(version: Int) {
    ask("login", version.toString())
    CookieSentinel.clearAuthCookiesOnly()
    auth.onSessionAuthenticated(AuthenticatedUserProfile(1, "alpha", "A"), "_t=lab$version; cf_clearance=fixture")
}

private suspend fun awaitState(ok: () -> Boolean) = withTimeout(20000L) {
    while (!ok()) delay(40)
}

private suspend fun verify(path: String, fallback: Boolean = false, reload: Boolean = false) {
    val gate = AndroidVerificationEnginePolicy.VerificationEpochGate()
    fun visit(target: String, expected: Int): Long {
        val url = "https://linux.do$target"
        val epoch = gate.onPageStarted(url)
        val result = ask("page", target)
        val status = result.getValue("status").jsonPrimitive.int
        check(status == expected)
        if (status >= 400) gate.onMainFrameHttpError(url, status, result.getValue("challenge").jsonPrimitive.boolean)
        gate.onMainFrameCommitted(epoch)
        check(gate.canCompleteVerification(epoch, true, false) == (status == 200))
        return epoch
    }
    val before = ask("clearance", "").getValue("observed").jsonPrimitive.content
    val failed = visit(path, 429)
    if (fallback) visit(path, 404)
    if (fallback) check(policy.shouldFallbackSubpathHttpErrorToForumRoot("https://linux.do$path", 404, false, false))
    if (reload) ask("reload", "/")
    visit("/", 200)
    check(!gate.canCompleteVerification(failed, true, false))
    val decision = policy.evaluateForumDocumentCompletion(!reload, !reload, true, fallback, reload)
    check(decision == AndroidVerificationEnginePolicy.ForumDocumentVerificationDecision.COMPLETE)
    val tracker = AndroidVerificationEnginePolicy.ClearanceSettleTracker(before, System.currentTimeMillis())
    fun stable() = tracker.evaluate(ask("clearance", "").getValue("observed").jsonPrimitive.content, System.currentTimeMillis())
    check(!stable())
    delay(1400)
    check(stable())
    NetworkPolicyEngine.cf429Classifier.reset()
    NetworkPolicyEngine.backgroundChallengeTracker.reset()
    NetworkPolicyEngine.clearVerifyAttentionAndSnooze()
    NetworkPolicyEngine.noteVerifyPassedForLoop()
    repo.clearChallengeCooldown()
    repo.clearLocalChallengeRateLimitCooldown()
}

fun main() = runBlocking {
    val fixture = ForumChallengeIsolationTest()
    fixture.setup()
    repo.postForegroundBgGateMs = 3000
    try {
        auth.webViewHttpExecutor = { url, method, form, headers ->
            val bg = headers["Discourse-Background"] == "true"
            val body = formEntries(form.orEmpty()).joinToString("&") { (key, value) ->
                URLEncoder.encode(key, "UTF-8") + "=" + URLEncoder.encode(value, "UTF-8")
            }
            val config = AndroidHttpBridgeConfig("1", url, method,
                AndroidWebViewBridgeContract.sanitizeJsHeaders(headers, true), body, "https://linux.do/",
                "alpha", "", false, "csrf error", AndroidWebViewBridgeContract.computeTimeouts(method == "GET", bg))
            val response = ask("fetch", AndroidWebViewBridgeContract.buildHttpBridgeScript(config))
            val status = response.getValue("status").jsonPrimitive.int
            val text = tagWebViewChallengeBody(status, response.getValue("body").jsonPrimitive.content,
                response.getValue("challenge").jsonPrimitive.content)
            if (!bg && status == 429) {
                val op = if (method == "GET") challengeReadKey(auth.sessionGeneration, method, url) else null
                val action = NetworkPolicyEngine.handleForegroundChallenge429(status, text, operation = op,
                    manualRetry = kotlin.coroutines.coroutineContext[ActiveCallDeadlineContext]?.manualRetryKey != null)
                if (action is ForegroundChallenge429Action.Backoff) repo.noteForegroundChallenge429Cooldown(action.remainingMs)
            }
            status to text
        }
        fun count() = ask("count", "").getValue("count").jsonPrimitive.int
        suspend fun timings() = repo.sendTopicTimings(ConsolidatedTimingBatch(42, 1200, mutableMapOf(1 to 1200)))
        suspend fun draft() = repo.saveCloudDraft("topic_42", 0, "fixture", topicId = 42)
        stage("notifications", "clean")
        login(1)
        repo.refreshUnreadNotifications()
        awaitState { count() >= 2 }
        delay(2000)
        repo.refreshUnreadNotifications()
        check(count() == 2) // Do not repeat the notification during the denial hold.
        delay(6400) // The passive probe is shared for eight seconds.
        if (!repo.isBackgroundChallengeCooldownActive()) repo.fetchCurrentUserProfile(background = true)
        awaitState { repo.isBackgroundChallengeCooldownActive() }
        check(auth.isAuthorized())
        stage("topic", "slow")
        runCatching { repo.fetchTopicDetail(42) }
        verify("/t/42")
        repo.fetchTopicDetail(42)
        stage("timings", "switch")
        delay(3200)
        // This trace was compressed. A fast run can still be inside the first
        // denial's 30 s hold. Only resume when the real dispatch gate opens.
        if (repo.backgroundDispatchPause("POST", "https://linux.do/topics/timings") != null) {
            timings()
            check(count() == 0)
            withTimeout(32000) {
                while (repo.backgroundDispatchPause("POST", "https://linux.do/topics/timings") != null) delay(500)
            }
        }
        check(timings() == 403)
        awaitState { !auth.isAuthorized() }
        stage("login-again", "loss")
        login(2)
        draft()
        timings()
        stage("reply-denied", "narrow")
        check(runCatching { repo.createPost(42, "fixture") }.isFailure)
        awaitState { repo.isBackgroundChallengeCooldownActive() }
        val after = count()
        val start = System.nanoTime()
        for (ms in listOf(1483L, 4932L, 9554L)) {
            delay(ms - (System.nanoTime() - start) / 1000000)
            check(runCatching { draft() }.isFailure)
            check(count() == after)
            ask("blocked-draft", ms.toString())
        }
        check(auth.isAuthorized() && !NetworkPolicyEngine.verifyAttentionNeeded)
        stage("missing-session", "switch")
        ask("expire", "")
        repeat(2) { check(runCatching { repo.createPost(42, "fixture") }.isFailure) }
        check(count() == 0)
        verify("/t/42")
        timings()
        repo.fetchDirectChatSnapshot(1, "alpha")
        check(runCatching { repo.createPost(42, "fixture") }.exceptionOrNull() is ApiMutationException)
        check(count() == 2)
        stage("feed", "slow")
        runCatching { repo.fetchTopics() }
        verify("/latest")
        repo.fetchTopics()
        // The trace reaches history well after the write hold. During the
        // compressed part, no fresh passive probes should be launched.
        withTimeout(32000L) {
            while (runCatching { repo.requireConfirmedWriteSession() }.isFailure) delay(500)
        }
        stage("private-poll", "loss")
        check(repo.fetchDirectChatSnapshot(1, "alpha") == null)
        repo.refreshUnreadNotifications()
        timings()
        awaitState { count() == 2 }
        delay(8300)
        stage("history", "clean")
        runCatching { repo.fetchReadHistoryTopics() }
        delay(2732)
        repo.prepareForManualRecovery(explicitRetry = false)
        runCatching { repo.fetchReadHistoryTopics() }
        check(count() == 1)
        verify("/read", fallback = true)
        runCatching { repo.fetchReadHistoryTopics() }
        awaitState { !auth.isAuthorized() }
        stage("login-challenge", "loss")
        repeat(3) { check(ask("page", "/login").getValue("challenge").jsonPrimitive.boolean) }
        repo.testForumConnection()
        verify("/about")
        stage("network-mode", "switch")
        EchRoutingPolicy.selectMode(EchRoutingMode.SYSTEM_DEFAULT)
        ask("page", "/login")
        EchRoutingPolicy.selectMode(EchRoutingMode.SMART_AUTO)
        login(3)
        check(runCatching { repo.requireBrowserWriteCredential(false, false) }.exceptionOrNull() is ApiMutationException)
        delay(3200)
        check(repo.refreshUnreadNotifications() == 0)
        check(repo.fetchDirectChatSnapshot(1, "alpha") != null)
        stage("history-reload", "narrow")
        runCatching { repo.fetchReadHistoryTopics() }
        ask("page", "/read")
        ask("close", "")
        verify("/", reload = true)
        stage("recovered", "clean")
        repo.createPost(42, "fixture")
        repo.fetchChatHistory("alpha", 7, null)
        ask("complete", "")
        Unit
    } finally { fixture.reset() }
}
