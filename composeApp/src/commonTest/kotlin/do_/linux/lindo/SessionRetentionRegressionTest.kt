package do_.linux.lindo

import do_.linux.lindo.core.network.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import kotlin.test.*

class SessionRetentionRegressionTest {
    private val user = AuthenticatedUserProfile(userId = 7, username = "reader", displayName = "Reader")
    private val guestPage = """<meta name="csrf-token" content="csrf"><script id="data-preloaded" type="application/json">{"site":{}}</script>"""
    private val userJson = """{"id":7,"username":"reader","name":"Reader"}"""

    @BeforeTest fun reset() {
        SavedAccounts.resetForTest()
        NetworkPolicyEngine.resetForTesting()
        UserApiKeyAuthManager.onPersistSession = null
        UserApiKeyAuthManager.onLogoutPlatformClear = null
        UserApiKeyAuthManager.onAuthStateChanged = null
        UserApiKeyAuthManager.onPrepareManualRecovery = null
        UserApiKeyAuthManager.onSyncCookieToPlatform = null
        UserApiKeyAuthManager.webViewHttpExecutor = null
        UserApiKeyAuthManager.logout()
        CookieSentinel.clearAll()
        LinuxDoRepository.clearChallengeCooldown()
        LinuxDoRepository.clearTransientRateLimit()
        UserApiKeyAuthManager.requireBrowserTransportOnly = true
    }
    @AfterTest fun cleanup() { reset(); UserApiKeyAuthManager.requireBrowserTransportOnly = false }
    private fun login() {
        SavedAccounts.configure(null) {}
        UserApiKeyAuthManager.onSessionAuthenticated(user, "_t=saved-token")
    }

    @Test fun explicitLoginInvalidatesChecksEvenIfWebViewAlreadySyncedTheSameAccountToken() {
        login()
        CookieSentinel.syncFromAuthoritativeBrowserCookieString("_t=rotated")
        val before = UserApiKeyAuthManager.sessionGeneration
        UserApiKeyAuthManager.onSessionAuthenticated(user, "_t=rotated")
        assertTrue(UserApiKeyAuthManager.sessionGeneration > before)
        assertEquals("reader", UserApiKeyAuthManager.currentUser?.username)
        assertFalse(SavedAccounts.accounts.single().needsLogin)
    }

    @Test fun partialOrContradictoryForumPreloadsCannotProveLogout() {
        val partial = """<script id="data-preloaded">{"siteSettings":{}}</script>"""
        assertEquals(DiscourseSessionPage.Unknown, readDiscourseSessionPage(200, partial))
        assertEquals(DiscourseSessionPage.Unknown, readDiscourseSessionPage(200, """<html class="logged-in">$guestPage</html>"""))
        assertEquals(DiscourseSessionPage.Unknown, readDiscourseSessionPage(200, """$guestPage<div id="current-user"></div>"""))
    }

    @Test fun newerPrivateReadStopsAnOlderGuestCheck() = runTest {
        login()
        val requests = mutableListOf<String>()
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            requests += url.substringAfter("linux.do").substringBefore('?')
            when {
                url.contains("/notifications.json") -> 200 to """{"notifications":[]}"""
                url.endsWith("/session/current.json") -> 404 to ""
                else -> 200 to guestPage
            }
        }
        UserApiKeyAuthManager.onPrepareManualRecovery = { LinuxDoRepository.fetchUserNotifications() }
        LinuxDoRepository.fetchCurrentUserProfile()
        assertTrue(UserApiKeyAuthManager.isAuthorized())
        assertEquals(listOf("/session/current.json", "/notifications.json"), requests)
        assertTrue(LinuxDoRepository.sessionReseedGuard.canRestore("saved-token", UserApiKeyAuthManager.sessionGeneration))
    }

    @Test fun reauthDuringGuestConfirmationKeepsNewSessionEvenWhenCookieIsUnchanged() = runTest {
        login()
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            if (url == "https://linux.do/") {
                UserApiKeyAuthManager.onSessionAuthenticated(user, "_t=saved-token")
                200 to guestPage
            } else 404 to ""
        }
        // AccountSessionGate cancels reads that crossed an explicit sign-in.
        assertFailsWith<kotlinx.coroutines.CancellationException> { LinuxDoRepository.fetchCurrentUserProfile() }
        assertTrue(UserApiKeyAuthManager.isAuthorized())
        assertNull(UserApiKeyAuthManager.expiredSessionUsername)
    }

    @Test fun partialBrowserSnapshotRestoresAccountButNeverOldCloudflareTickets() {
        val cookies = sessionCookiesForRestore("theme=dark; cf_clearance=live", "_t=saved; _forum_session=session; cf_clearance=old; __cf_bm=old")
        assertTrue(cookies.contains("_t=saved"))
        assertTrue(cookies.contains("_forum_session=session"))
        assertTrue(cookies.contains("cf_clearance=live"))
        assertFalse(cookies.contains("old"))
        CookieSentinel.clearAll()
        UserApiKeyAuthManager.restorePersistedSession(user, null, cookies)
        assertTrue(UserApiKeyAuthManager.hasValidWebSessionCookie())
        assertEquals("reader", UserApiKeyAuthManager.currentUser?.username)
    }
    @Test fun currentBrowserSessionWinsOverSavedAccountCookies() {
        assertEquals("_t=rotated; _forum_session=new", sessionCookiesForRestore(
            "_t=rotated; _forum_session=new", "_t=stale; _forum_session=old"))
        assertEquals("", sessionCookiesForRestore("", "cf_clearance=expired"))
    }
    @Test fun twoEndpointFailuresDoNotDestroySavedAccountWithoutIndependentGuestEvidence() = runTest {
        login()
        var probes = 0
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            if (url.endsWith("/session/current.json")) { probes++; 404 to "" }
            else 503 to "upstream unavailable"
        }
        assertNull(LinuxDoRepository.fetchCurrentUserProfile())
        assertEquals(2, probes)
        assertTrue(UserApiKeyAuthManager.isAuthorized())
        assertFalse(SavedAccounts.accounts.single().needsLogin)
        assertEquals("saved-token", CookieSentinel.resolveWinningCookies()["_t"]?.value)
    }
    @Test fun authenticatedForumPreloadRecoversWhenSessionEndpointIsUnavailable() = runTest {
        login()
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            when {
                url.endsWith("/session/current.json") -> 404 to ""
                url == "https://linux.do/" -> 200 to """<script id="data-preloaded" type="application/json">{"currentUser":$userJson}</script>"""
                else -> 200 to "{}"
            }
        }
        assertNotNull(LinuxDoRepository.fetchCurrentUserProfile())
        assertEquals("reader", UserApiKeyAuthManager.currentUser?.username)
        assertFalse(SavedAccounts.accounts.single().needsLogin)
    }
    @Test fun actualGuestDocumentStillExpiresAnInvalidSession() = runTest {
        login()
        val requests = mutableListOf<String>()
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            requests += url
            if (url == "https://linux.do/") 200 to guestPage else 404 to ""
        }
        assertNull(LinuxDoRepository.fetchCurrentUserProfile())
        assertEquals(listOf("https://linux.do/session/current.json", "https://linux.do/session/current.json", "https://linux.do/"), requests)
        assertFalse(UserApiKeyAuthManager.isAuthorized())
        assertTrue(SavedAccounts.accounts.single().needsLogin)
        assertEquals("reader", UserApiKeyAuthManager.expiredSessionUsername)
    }

    @Test fun expiredSessionNoticeClearsOnReauthOrExplicitLogoutAndErrorKindPrioritizesRelogin() = runTest {
        login()
        UserApiKeyAuthManager.handleServerAuthInvalidated()
        assertEquals("reader", UserApiKeyAuthManager.expiredSessionUsername)

        // Even before local isAuthorized flips, explicit not_logged_in / expired copy must offer relogin rather than lacks-trust-level
        assertEquals(
            do_.linux.lindo.core.copy.UiErrorKind.GUEST_LOGIN_REQUIRED,
            do_.linux.lindo.core.copy.UiErrorKind.classify("登录状态已过期，请重新登录", isAuthorized = true)
        )
        assertEquals(
            do_.linux.lindo.core.copy.UiErrorKind.GUEST_LOGIN_REQUIRED,
            do_.linux.lindo.core.copy.UiErrorKind.classify("""{"errors":["您需要登录才能执行此操作。"],"error_type":"not_logged_in"}""", isAuthorized = true)
        )

        UserApiKeyAuthManager.onSessionAuthenticated(user, "_t=fresh-token")
        assertNull(UserApiKeyAuthManager.expiredSessionUsername)

        UserApiKeyAuthManager.handleServerAuthInvalidated()
        assertEquals("reader", UserApiKeyAuthManager.expiredSessionUsername)
        UserApiKeyAuthManager.logout(removeSavedAccount = true)
        assertNull(UserApiKeyAuthManager.expiredSessionUsername)
    }

    @Test fun webViewReadNotLoggedInWithLoggedInHeaderRetriesPublicReadWithoutHeader() = runTest {
        login()
        val seenLoggedInHeaders = mutableListOf<Boolean>()
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, headers ->
            when {
                url.startsWith("https://linux.do/latest.json") -> {
                    val hasLoggedInHdr = headers.containsKey("Discourse-Logged-In")
                    seenLoggedInHeaders += hasLoggedInHdr
                    if (hasLoggedInHdr) {
                        403 to """{"errors":["You need to be logged in to do that."],"error_type":"not_logged_in"}"""
                    } else {
                        200 to """{"users":[],"topic_list":{"topics":[]}}"""
                    }
                }
                else -> 200 to """{"current_user":$userJson}"""
            }
        }
        val topics = LinuxDoRepository.fetchTopics("/latest.json")
        assertTrue(topics.isEmpty())
        assertEquals(listOf(true, false), seenLoggedInHeaders)
    }
    @Test fun guestHtmlDoesNotInvalidateAnApiKeyOnlyAccount() = runTest {
        SavedAccounts.configure(null) {}
        UserApiKeyAuthManager.restorePersistedSession(user, "valid-api-key", "")
        SavedAccounts.captureCurrent()
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            if (url == "https://linux.do/") 200 to guestPage else 404 to ""
        }
        LinuxDoRepository.fetchCurrentUserProfile()
        assertEquals("valid-api-key", UserApiKeyAuthManager.getApiKey())
        assertFalse(SavedAccounts.accounts.single().needsLogin)
    }
    @Test fun challengeDuringConfirmationPreservesTheAccount() = runTest {
        login()
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            if (url == "https://linux.do/") 403 to "<html>cf-browser-verification</html>" else 404 to ""
        }
        LinuxDoRepository.fetchCurrentUserProfile()
        assertTrue(UserApiKeyAuthManager.isAuthorized())
        assertFalse(SavedAccounts.accounts.single().needsLogin)
    }
    @Test fun confirmationWaitsForPlatformCookieRestore() = runTest {
        login()
        var ready = false
        var probes = 0
        UserApiKeyAuthManager.onPrepareManualRecovery = { delay(250); ready = true }
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            if (url.endsWith("/session/current.json")) {
                probes++
                if (probes == 1) 404 to "" else { assertTrue(ready); 200 to """{"current_user":$userJson}""" }
            } else 200 to "{}"
        }
        assertNotNull(LinuxDoRepository.fetchCurrentUserProfile())
        assertEquals(2, probes)
        assertTrue(UserApiKeyAuthManager.isAuthorized())
    }
    @Test fun oldFailureCannotInvalidateNewTokenForSameAccount() = runTest {
        login()
        UserApiKeyAuthManager.webViewHttpExecutor = { _, _, _, _ ->
            CookieSentinel.ingestRawCookieString("_t=new-token")
            404 to ""
        }
        LinuxDoRepository.fetchCurrentUserProfile()
        assertTrue(UserApiKeyAuthManager.isAuthorized())
        assertEquals("new-token", CookieSentinel.resolveWinningCookies()["_t"]?.value)
        assertFalse(SavedAccounts.accounts.single().needsLogin)
    }
    @Test fun preloadParserSupportsLegacyAndRejectsChallengeAndMalformedHtml() {
        val legacy = "<div id='data-preloaded' data-preloaded='{\"currentUser\":$userJson}'></div>"
        val modernAnonGuest = """<!DOCTYPE html><html lang="en" class="text-size-normal anon"><head><meta name="discourse_current_homepage" content="latest"></head><body><div id="data-preloaded" data-preloaded="{&quot;site&quot;:&quot;{}&quot;}"></div></body></html>"""
        assertIs<DiscourseSessionPage.Authenticated>(readDiscourseSessionPage(200, legacy))
        assertEquals(DiscourseSessionPage.Guest, readDiscourseSessionPage(200, guestPage))
        assertEquals(DiscourseSessionPage.Guest, readDiscourseSessionPage(200, modernAnonGuest))
        assertEquals(DiscourseSessionPage.Unknown, readDiscourseSessionPage(200, "<html>Just a moment...</html>"))
        assertEquals(DiscourseSessionPage.Unknown, readDiscourseSessionPage(200, "<div id='data-preloaded' data-preloaded='{}'></div>"))
        assertEquals(DiscourseSessionPage.Unknown, readDiscourseSessionPage(200, "<script id='data-preloaded'>broken</script>"))
        assertEquals(DiscourseSessionPage.Unknown, readDiscourseSessionPage(503, guestPage))
    }

    @Test fun publicGuestFallbackKeeps429InsteadOfReportingExpiredLogin() = runTest {
        login()
        val enabled = NetworkRecoveryPolicy.androidEnabled
        val handled = UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit
        val logged = mutableListOf<Boolean>()
        try {
            NetworkRecoveryPolicy.androidEnabled = true
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = true
            UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, headers ->
                if (url.contains("/t/3304843.json")) {
                    logged += headers.containsKey("Discourse-Logged-In")
                    if (logged.last()) {
                        403 to """{"error_type":"not_logged_in","errors":["You need to be logged in"]}"""
                    } else {
                        429 to """{"extras":{"wait_seconds":12}}"""
                    }
                } else 200 to "{}"
            }
            val topic = LinuxDoRepository.fetchTopicDetail(3304843)
            assertEquals(listOf(true, false), logged)
            assertEquals(do_.linux.lindo.core.copy.LinDoNetworkCopy.RATE_LIMITED_SHORT.text, topic?.loadError)
            assertTrue(UserApiKeyAuthManager.isAuthorized())
        } finally {
            NetworkRecoveryPolicy.androidEnabled = enabled
            UserApiKeyAuthManager.platformHandlesChallengeAndRateLimit = handled
        }
    }

    @Test fun authOnlyReadNotLoggedInSurvivesGuestFallbackAndSession403InvalidAccessTriggersGuestCheck() = runTest {
        login()
        // 1. Auth-only /notifications.json returning 403 not_logged_in MUST NOT fire a redundant guest retry
        //    (which previously burned Cloudflare quota and tripped 429 bursts) and MUST preserve Authentication.
        var notifCalls = 0
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, headers ->
            when {
                url.contains("/notifications.json") -> {
                    notifCalls++
                    if (headers.containsKey("Discourse-Logged-In")) {
                        403 to """{"errors":["You need to be logged in to do that."],"error_type":"not_logged_in"}"""
                    } else {
                        403 to """{"errors":["You are not permitted to view the requested resource."],"error_type":"invalid_access"}"""
                    }
                }
                else -> 200 to "{}"
            }
        }
        val notifErr = assertFailsWith<ApiReadException> {
            LinuxDoRepository.fetchUserNotifications()
        }
        assertEquals(ApiFailureKind.Authentication, notifErr.kind)
        assertEquals(1, notifCalls, "Auth-only /notifications.json must not fire a redundant guest retry after 403 not_logged_in")

        // Verify auth-only URL classification: auth-only endpoints skip guest fallback, public feeds/topics keep it.
        assertTrue(LinuxDoRepository.isAuthOnlyReadUrl("https://linux.do/notifications.json?limit=60&silent=true"))
        assertTrue(LinuxDoRepository.isAuthOnlyReadUrl("https://linux.do/notifications.json?before_created_at=2026-12-06T00%3A00%3A00.000000Z&before_id=123&limit=60"))
        assertTrue(LinuxDoRepository.isAuthOnlyReadUrl("https://linux.do/drafts.json"))
        assertTrue(LinuxDoRepository.isAuthOnlyReadUrl("https://linux.do/u/reader/bookmarks.json?page=0"))
        assertTrue(LinuxDoRepository.isAuthOnlyReadUrl("https://linux.do/topics/private-messages/reader.json"))
        assertTrue(LinuxDoRepository.isAuthOnlyReadUrl("https://linux.do/unread.json"))
        assertTrue(LinuxDoRepository.isAuthOnlyReadUrl("https://linux.do/search.json?q=lindo&page=1"))
        assertTrue(LinuxDoRepository.isAuthOnlyReadUrl("https://linux.do/search/query.json?term=lindo"))
        assertFalse(LinuxDoRepository.isAuthOnlyReadUrl("https://linux.do/latest.json?no_definitions=true"))
        assertFalse(LinuxDoRepository.isAuthOnlyReadUrl("https://linux.do/t/3065931.json?track_visit=true"))
        assertFalse(LinuxDoRepository.isAuthOnlyReadUrl("https://linux.do/u/reader.json"))

        // Restricted topic (/t/3304843.json) returning 403 not_logged_in with Discourse-Logged-In and
        // 403 invalid_access without it MUST still keep 403 not_logged_in rather than clobbering with invalid_access.
        val topicHeadersSeen = mutableListOf<Boolean>()
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, headers ->
            when {
                url.contains("/t/3304843.json") -> {
                    val hasLoggedIn = headers.containsKey("Discourse-Logged-In")
                    topicHeadersSeen += hasLoggedIn
                    if (hasLoggedIn) {
                        403 to """{"errors":["You need to be logged in to do that."],"error_type":"not_logged_in"}"""
                    } else {
                        403 to """{"errors":["You are not permitted to view the requested resource."],"error_type":"invalid_access"}"""
                    }
                }
                else -> 200 to "{}"
            }
        }
        val restrictedTopic = LinuxDoRepository.fetchTopicDetail(3304843)
        assertEquals(listOf(true, false), topicHeadersSeen)
        assertEquals(
            do_.linux.lindo.core.copy.LinDoNetworkCopy.AUTH_EXPIRED_SHORT.text,
            restrictedTopic?.loadError,
            "Restricted topic must preserve auth-expired signal over guest invalid_access"
        )

        // 2. /session/current.json returning 403 invalid_access confirms against forum HTML before expiring session:
        //    - Authenticated HTML keeps the session alive;
        //    - Explicit Guest HTML expires the invalid session cleanly.
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            when {
                url.endsWith("/session/current.json") ->
                    403 to """{"errors":["You are not permitted to view the requested resource."],"error_type":"invalid_access"}"""
                url == "https://linux.do/" ->
                    200 to """<script id="data-preloaded" type="application/json">{"currentUser":$userJson}</script>"""
                else -> 200 to "{}"
            }
        }
        assertNotNull(LinuxDoRepository.fetchCurrentUserProfile())
        assertTrue(UserApiKeyAuthManager.isAuthorized())

        val requests = mutableListOf<String>()
        UserApiKeyAuthManager.webViewHttpExecutor = { url, _, _, _ ->
            requests += url
            when {
                url.endsWith("/session/current.json") ->
                    403 to """{"errors":["You are not permitted to view the requested resource."],"error_type":"invalid_access"}"""
                url == "https://linux.do/" -> 200 to guestPage
                else -> 200 to "{}"
            }
        }
        assertNull(LinuxDoRepository.fetchCurrentUserProfile())
        assertEquals(listOf("https://linux.do/session/current.json", "https://linux.do/session/current.json", "https://linux.do/"), requests)
        assertFalse(UserApiKeyAuthManager.isAuthorized())
        assertTrue(SavedAccounts.accounts.single().needsLogin)

        // 3. Stale browser cookie sync after logout (allowAuthCookies = false) must NEVER resurrect `_t`
        //    or re-authorize the logged-out session, while still allowing `cf_clearance` updates.
        CookieSentinel.syncFromAuthoritativeBrowserCookieString(
            "_t=stale_resurrected_token; _forum_session=stale_sess; cf_clearance=cf_guest_ok",
            allowAuthCookies = false
        )
        assertFalse(UserApiKeyAuthManager.isAuthorized(), "Logged-out cookie sync must never resurrect _t session")
        assertNull(CookieSentinel.resolveWinningCookies(targetHost = "linux.do")["_t"])
        assertEquals("cf_guest_ok", CookieSentinel.resolveWinningCookies(targetHost = "linux.do")["cf_clearance"]?.value)
    }
}
