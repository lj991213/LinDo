package do_.linux.lindo

import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.ui.PostSignatureSection
import kotlin.io.encoding.Base64
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 26)
class AnimatedSignaturePlaybackTest {
    @get:Rule val ui = createComposeRule()

    @Test
    fun extensionlessImageChangesColourAfterTheFirstFrame() {
        // Exercise the real Coil -> Compose -> Android WebView path, without the network.
        val svg = """<svg xmlns="http://www.w3.org/2000/svg" width="150" height="48">
            <rect width="150" height="48" fill="red">
                <animate attributeName="fill" calcMode="discrete" values="red;blue" dur="1s" repeatCount="indefinite"/>
            </rect>
        </svg>"""
        val url = "data:image/svg+xml;base64," + Base64.encode(svg.encodeToByteArray())
        val post = PostItemModel(
            id = 1, postNumber = 1, userId = 1, username = "demo",
            userSignature = """<img src="$url">"""
        )
        ui.setContent {
            PostSignatureSection(post = post, enableAnimations = false, onOpenLink = {})
        }
        val signature = ui.onNodeWithTag("post_signature_1")
        var sawBlue = false
        // Seeing the initial red Coil placeholder is insufficient. Require a full
        // transition back from blue to red inside the mounted WebView.
        ui.waitUntil(timeoutMillis = 12_000) {
            val pixels = signature.captureToImage().toPixelMap()
            val sample = pixels[pixels.width / 8, pixels.height * 2 / 3]
            if (sample.blue > 0.8f && sample.red < 0.2f) sawBlue = true
            sawBlue && sample.red > 0.8f && sample.blue < 0.2f
        }
    }
}
