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

// Even Coil's preview handler touches the singleton. Install the same offline-capable
// loader before either a chat portrait or a post image is composed, regardless of test order.
internal fun useTestImageLoader() {
    coil3.SingletonImageLoader.setSafe { context ->
      coil3.ImageLoader.Builder(context).diskCache(null).components {
        add(coil3.network.ktor3.KtorNetworkFetcherFactory(httpClient = { LinuxDoRepository.imageHttpClient }))
      }.build()
    }
}

@OptIn(ExperimentalTestApi::class)
class PostImageRecoveryTest {
 @Test fun interruptedThenHealthy() = recover(0)
 @Test fun rateLimitRequiresExplicitRetry() = recover(429)
 @Test fun serviceUnavailableRequiresExplicitRetry() = recover(503)
 @Test fun gatewayTimeoutRequiresExplicitRetry() = recover(504)
 @Test fun twoRestoresCannotLoop() = recover(0, secondFailure = true)

 private fun recover(status: Int, secondFailure: Boolean = false) = runDesktopComposeUiTest(width=420,height=340) {
    val image = ByteArrayOutputStream().apply {
      ImageIO.write(BufferedImage(2,1,BufferedImage.TYPE_INT_RGB),"png",this)
    }.toByteArray()
    useTestImageLoader()
    val tag="post_image_skeleton_0"
    val gallery=PostBlockNode.ImageGallery(urls=listOf("https://linux.do/uploads/default/original/3X/a/a/fixture-$status-$secondFailure.png"),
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
      UserApiKeyAuthManager.webViewBinaryFetcher=old
      UserApiKeyAuthManager.requireBrowserTransportOnly=oldRequired
    }
 }
}
