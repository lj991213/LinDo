package do_.linux.lindo.ui

import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import do_.linux.lindo.core.network.LinuxDoRepository
import do_.linux.lindo.core.network.UserApiKeyAuthManager
import do_.linux.lindo.core.render.PostBlockNode
import do_.linux.lindo.ui.components.LocalLinDoNetworkRestoreVersion
import do_.linux.lindo.ui.components.LocalSiteVerificationRestoreVersion
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicInteger
import javax.imageio.ImageIO
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

// A different test may already have composed an avatar using Coil's default loader.
// Keep the fixture alive until Compose has disposed its requests, then restore the
// exact previous instance so the tests can run in any order in the same worker.
@OptIn(ExperimentalTestApi::class, coil3.annotation.DelicateCoilApi::class)
internal fun runImageComposeUiTest(width: Int, height: Int, block: ComposeUiTest.() -> Unit) {
    val context = coil3.PlatformContext.INSTANCE
    val previous = coil3.SingletonImageLoader.get(context)
    val fixture = coil3.ImageLoader.Builder(context).diskCache(null).components {
        add(coil3.network.ktor3.KtorNetworkFetcherFactory(httpClient = { LinuxDoRepository.imageHttpClient }))
    }.build()
    coil3.SingletonImageLoader.setUnsafe(fixture)
    try {
        runDesktopComposeUiTest(width = width, height = height) { block() }
    } finally {
        coil3.SingletonImageLoader.setUnsafe(previous)
        fixture.shutdown()
    }
}

@OptIn(ExperimentalTestApi::class)
class PostImageRecoveryTest {
 @Test fun restoresAlreadyInitializedLoaderAfterComposition() {
    val context = coil3.PlatformContext.INSTANCE
    val previous = coil3.SingletonImageLoader.get(context)
    runImageComposeUiTest(width = 200, height = 200) {
      kotlin.test.assertNotSame(previous, coil3.SingletonImageLoader.get(context))
    }
    kotlin.test.assertSame(previous, coil3.SingletonImageLoader.get(context))
 }

 @Test fun interruptedThenHealthy() = recover(0)
 @Test fun rateLimitFromEarlierFixtureDoesNotSuppressRecovery() {
    // Model a different test finishing with an outstanding server wait in the shared JVM.
    LinuxDoRepository.recordServerRateLimit("60")
    try {
      assertTrue(LinuxDoRepository.isRateLimitedNow())
      recover(0)
    } finally {
      LinuxDoRepository.clearTransientRateLimit()
    }
 }
 @Test fun activeRetryAfterInThisSessionBlocksAutomaticRetry() = recover(0, limitedOnRestore = true)
 @Test fun rateLimitRequiresExplicitRetry() = recover(429)
 @Test fun serviceUnavailableRequiresExplicitRetry() = recover(503)
 @Test fun gatewayTimeoutRequiresExplicitRetry() = recover(504)
 @Test fun twoRestoresCannotLoop() = recover(0, secondFailure = true)

 private fun recover(status: Int, secondFailure: Boolean = false, limitedOnRestore: Boolean = false) = runImageComposeUiTest(width=420,height=340) {
    // Start an independent simulated session. Never clear a wait on a restore event.
    LinuxDoRepository.clearTransientRateLimit()
    LinuxDoRepository.clearChallengeCooldown()
    val image = ByteArrayOutputStream().apply {
      ImageIO.write(BufferedImage(2,1,BufferedImage.TYPE_INT_RGB),"png",this)
    }.toByteArray()
    val tag="post_image_skeleton_0"
    // The repository binary cache outlives the per-test Coil loader.
    val fixtureId = java.util.UUID.randomUUID()
    val gallery=PostBlockNode.ImageGallery(urls=listOf("https://linux.do/uploads/default/original/3X/a/a/fixture-$fixtureId.png"),
      captions=listOf("body"), widths=listOf(320), heights=listOf(160))
    val hits=AtomicInteger(0)
    var restore by mutableStateOf(0)
    val healthy=java.util.concurrent.atomic.AtomicBoolean(false)
    val oldRequired=UserApiKeyAuthManager.requireBrowserTransportOnly
    val old=UserApiKeyAuthManager.webViewBinaryFetcher
    UserApiKeyAuthManager.requireBrowserTransportOnly=true
    UserApiKeyAuthManager.webViewBinaryFetcher={ _ ->
      hits.incrementAndGet()
      when {
        healthy.get() -> UserApiKeyAuthManager.BinaryHttpPayload(200,"image/png",image)
        status > 0 -> UserApiKeyAuthManager.BinaryHttpPayload(status, "text/plain", byteArrayOf())
        else -> null
      }
    }
    try {
      setContent {
        CompositionLocalProvider(LocalLinDoNetworkRestoreVersion provides restore,
          LocalSiteVerificationRestoreVersion provides restore, LocalLinDoAnimations provides false){
          PostRichContent(listOf(gallery),buildLinDoPalette(false),onOpenLink={})
        }
      }
      waitUntil(timeoutMillis=6000) { onAllNodesWithText("查看图片").fetchSemanticsNodes().isNotEmpty() }
      assertEquals(1,hits.get())
      if (limitedOnRestore) {
        LinuxDoRepository.recordServerRateLimit("60")
        runOnIdle { restore++ }
        waitForIdle()
        onNodeWithText("重试图片").assertExists()
        assertEquals(1, hits.get(), "a network change must respect the current Retry-After")
        assertTrue(LinuxDoRepository.hasActiveServerRateLimitWait())
        return@runImageComposeUiTest
      }
      if (secondFailure) {
        runOnIdle { restore++ }
        waitUntil(timeoutMillis=6000) { hits.get() == 2 && onAllNodesWithText("重试图片").fetchSemanticsNodes().isNotEmpty() }
      }
      healthy.set(true)
      runOnIdle{restore++}
      if (status > 0 || secondFailure) {
        waitForIdle()
        onNodeWithText("重试图片").assertExists().performClick()
      }
      waitUntil(timeoutMillis=6000){hits.get()>=2 && onAllNodesWithTag(tag).fetchSemanticsNodes().isEmpty() && onAllNodesWithContentDescription("body",useUnmergedTree=true).fetchSemanticsNodes().isNotEmpty()}
      assertEquals(if (secondFailure) 3 else 2,hits.get(),"visible image should recover in-place on restore")
    } finally {
      LinuxDoRepository.clearTransientRateLimit()
      LinuxDoRepository.clearChallengeCooldown()
      UserApiKeyAuthManager.webViewBinaryFetcher=old
      UserApiKeyAuthManager.requireBrowserTransportOnly=oldRequired
    }
 }
}
