package do_.linux.lindo.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.*
import coil3.compose.LocalAsyncImagePreviewHandler
import do_.linux.lindo.Issue9SafetyTest
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.core.network.*
import do_.linux.lindo.ui.components.LocalAllowAvatarLookup
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.*

@OptIn(ExperimentalTestApi::class, coil3.annotation.ExperimentalCoilApi::class)
class BoostVerificationReturnUiTest {
    @Test fun unchallengedReturnKeepsDraftAndOnlyManualTapRetries() = exercise(returnToDraft = true)
    @Test fun cancellingActualChallengeKeepsVerificationRequired() = exercise(returnToDraft = false)

    private fun exercise(returnToDraft: Boolean) = runImageComposeUiTest(width = 390, height = 728) {
        val fixture = Issue9SafetyTest()
        val auth = UserApiKeyAuthManager
        val recovery = PlatformSessionRecovery
        val oldHandler = recovery.verifySession
        val oldPill = recovery.verifyPillVisible
        val oldMessage = recovery.verificationMessage
        val oldVerifying = recovery.verifying
        val posts = CopyOnWriteArrayList<String>()
        val draft = "是一开始我也以为网络问题"
        val palette = buildLinDoPalette(true)
        val post = PostItemModel(77111, 7, 2, "bob", displayName = "Bob", createdAtText = "23m",
            createdAtIso = "2026-12-14T07:00:00Z", cookedHtml = "<p>测试短评</p>", avatarTemplate = "", canBoost = true)
        var sheet by mutableStateOf(false)
        var passed = 0
        var dismissed = 0
        var visits = 0
        fixture.setup()
        try {
            auth.restorePersistedSession(AuthenticatedUserProfile(1, "alice", "Alice"), null, "_t=fixture")
            recovery.verifyPillVisible = false
            recovery.verifying = false
            recovery.verificationMessage = null
            auth.webViewHttpExecutor = { url, method, form, _ ->
                if (method == "GET") 200 to "{}"
                else {
                    check(method == "POST" && url.endsWith("/posts/77111/boosts.json"))
                    posts.add(form?.get("raw").orEmpty())
                    if (posts.size == 1) {
                        NetworkPolicyEngine.noteForegroundWriteChallenge()
                        NetworkPolicyEngine.updateVerifyAttentionNeeded(true)
                        403 to "${CF_MITIGATED_CHALLENGE_PREFIX}<html>Just a moment...</html>"
                    } else 200 to """{"success":true}"""
                }
            }
            recovery.verifySession = {
                visits++
                if (returnToDraft) {
                    recovery.returnFromUnchallengedPage()
                    sheet = false
                }
                false
            }
            setContent {
                CompositionLocalProvider(
                    LocalPalette provides palette, LocalAllowAvatarLookup provides false,
                    LocalLinDoAnimations provides false, LocalInspectionMode provides true,
                    LocalAsyncImagePreviewHandler provides fixturePortraits
                ) {
                    MaterialTheme(colorScheme = buildMaterialSchemeFromPalette(palette)) {
                        CommunityPostFloor(
                            post = post, includeRemoteReplies = false, opUsername = "bob",
                            fontScale = 1f, enableAnimations = false, onInspectBadge = {},
                            onInspectUser = {}, onReplyFloor = {}, onQuoteFloor = { _, _ -> },
                            onRequestLogin = {}, onOpenWebUrl = { sheet = true }
                        )
                        if (sheet) SiteVerificationSheet(
                            restoreVersionProvider = { 0 }, onOpenBrowserVerify = { error("unexpected") },
                            onRetryVerified = { passed++ },
                            onDismiss = { dismissed++; recovery.verifyPillVisible = true; sheet = false }
                        )
                    }
                }
            }
            onNodeWithContentDescription("发短评").performClick()
            onNode(hasSetTextAction()).performTextInput(draft)
            onNodeWithContentDescription("发送短评").performClick()
            waitUntil(timeoutMillis = 6000) { onAllNodesWithText("去验证").fetchSemanticsNodes().isNotEmpty() }
            onNodeWithContentDescription("发送短评").assertIsNotEnabled()
            onNodeWithText("去验证").performClick()
            waitForIdle()
            assertEquals(1, visits)
            assertEquals(0, passed)
            assertEquals(listOf(draft), posts.toList())
            onNode(hasSetTextAction()).assertTextEquals(draft)
            if (returnToDraft) {
                assertEquals(0, dismissed)
                assertFalse(recovery.verifyPillVisible)
                assertFalse(NetworkPolicyEngine.verifyAttentionNeeded)
                assertTrue(NetworkPolicyEngine.hasUnresolvedForegroundWriteChallenge())
                onNodeWithText("去验证").assertDoesNotExist()
                onNodeWithContentDescription("发送短评").assertIsEnabled().performClick()
                waitUntil(timeoutMillis = 6000) { onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isEmpty() }
                assertEquals(listOf(draft, draft), posts.toList())
            } else {
                assertEquals(1, dismissed)
                assertTrue(recovery.verifyPillVisible)
                onNodeWithText("去验证").assertExists()
                onNodeWithContentDescription("发送短评").assertIsNotEnabled()
            }
        } finally {
            recovery.verifySession = oldHandler
            recovery.verifyPillVisible = oldPill
            recovery.verifying = oldVerifying
            recovery.verificationMessage = oldMessage
            fixture.reset()
        }
    }
}
