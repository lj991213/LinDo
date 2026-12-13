package do_.linux.lindo.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import coil3.asImage
import coil3.compose.AsyncImagePreviewHandler
import coil3.compose.LocalAsyncImagePreviewHandler
import do_.linux.lindo.core.model.PostItemModel
import do_.linux.lindo.ui.components.LocalAllowAvatarLookup
import java.io.File
import kotlin.test.*

@OptIn(ExperimentalTestApi::class, coil3.annotation.ExperimentalCoilApi::class)
class InlineReplyMediaUiTest {
    @Test fun parentReferenceDoesNotDuplicateTheImageLabel() = runImageComposeUiTest(width=390,height=240) {
        setContent {
            CompositionLocalProvider(LocalAllowAvatarLookup provides false, LocalInspectionMode provides true) {
                CommunityPostContent(postId=3, postNumber=3, cookedHtml="<p>好</p>", originalUrl=null,
                    targetReplyFloorNum=1, targetReplyDisplayName="小林", targetReplyUsername="lin",
                    targetReplyAvatarTemplate="", targetReplyAnimatedAvatar=null, enableAnimations=false,
                    repliedHtml="""<img src="/uploads/test.jpg">""", onJumpToFloorNumber={},
                    loadingReplyTarget=false, onSelectionChange={}, onOpenWebUrl={})
            }
        }
        onNodeWithText("图片",useUnmergedTree=true).assertDoesNotExist()
        onNodeWithContentDescription("原楼缩略图",useUnmergedTree=true).assertIsDisplayed()
    }

    @Test fun dark() = preview(true, false)
    @Test fun lightweight() = preview(false, true)
    @Test fun lightweightDark() = preview(true, true)
    @Test fun narrow() = preview(false, false, 320)
    private fun preview(dark:Boolean, lite:Boolean, width:Int=390) =
        runImageComposeUiTest(width=width,height=if (width == 320) 815 else 715) {
            val p = buildLinDoPalette(dark,if(lite) BrandThemeOption.BAMBOO_GREEN else BrandThemeOption.WARM_ORANGE,
                if(lite) LinDoVisualStyle.LIGHTWEIGHT else LinDoVisualStyle.STANDARD)
            val parent = PostItemModel(367,367,3,"moon",displayName="月下听风",createdAtText="3m",
                avatarTemplate="/user_avatar/linux.do/moon/{size}/1.png",replyCount=4,
                cookedHtml="<p>手机上怎么切换网络模式？能发一张截图看看吗？</p>")
            fun post(n:Int, name:String, html:String) = PostItemModel(n,n,n,"user$n",displayName=name,
                avatarTemplate="/user_avatar/linux.do/user$n/{size}/1.png", replyToPostNumber=367,
                cookedHtml=html,createdAtText="1m")
            val replies = listOf(
                post(368,"南方来信","""<div class="lightbox-wrapper"><a href="/full.jpg" class="lightbox"><img src="/uploads/thumb.jpg"></a></div>"""),
                post(369,"阿澈","""<p>再补一段操作录屏。</p><video src="/clip.mp4" poster="/uploads/poster.jpg"></video>"""),
                post(370,"初夏","""<audio src="/recording.ogg"></audio><a class="attachment" href="/demo.pdf">设置说明.pdf</a>"""),
                post(371,"木木","""<p>切到跟随系统网络就可以了，谢谢！</p>"""))
            val fixtures = AsyncImagePreviewHandler { request ->
                val url = request.data.toString()
                val pose = when {
                    "user368" in url -> "greeting"
                    "user369" in url -> "reading"
                    "user370" in url -> "success"
                    else -> "rest"
                }
                val screen = if (url.contains("poster")) "welcome-lite-390" else "welcome-standard-390"
                val shot = System.getenv("LINDO_PREVIEW_DIR")?.let { File(it,"$screen.png") }
                val resource = "src/commonMain/composeResources/drawable/lindo_mascot_$pose.png"
                val file = shot?.takeIf { "/uploads/" in url && it.isFile }
                    ?: listOf(File(resource),File("composeApp/$resource")).first { it.exists() }
                org.jetbrains.skia.Bitmap.makeFromImage(org.jetbrains.skia.Image.makeFromEncoded(file.readBytes())).asImage()
            }
            var floor = 0
            setContent {
                CompositionLocalProvider(LocalPalette provides p, LocalDensity provides Density(1f,if(width==320) 1.18f else 1f),
                    LocalInspectionMode provides true, LocalAsyncImagePreviewHandler provides fixtures,
                    LocalAllowAvatarLookup provides false, LocalLinDoAnimations provides false) {
                    Column(Modifier.fillMaxSize().background(p.canvas).padding(top = 8.dp)) {
                        CommunityPostFloor(post=parent,childReplies=replies,initiallyExpandInlineReplies=true,
                            includeRemoteReplies=false,opUsername="user368",fontScale=1f,enableAnimations=false,
                            onInspectBadge={},onInspectUser={},onReplyFloor={},onQuoteFloor={_,_->},
                            onJumpToFloorNumber={ floor=it },onRequestLogin={})
                    }
                }
            }
            onNodeWithText("图片").assertDoesNotExist()
            onNodeWithTag("reply_media_368_0",useUnmergedTree=true).assertIsDisplayed()
            onNodeWithTag("reply_media_369_0",useUnmergedTree=true).assertIsDisplayed()
            onNodeWithText("设置说明.pdf",useUnmergedTree=true).assertIsDisplayed()
            onNodeWithText("音频",useUnmergedTree=true).assertIsDisplayed()
            savePreview("replies-${if(lite) "lite" else "standard"}-${if(dark) "dark" else "light"}")
            onNodeWithTag("reply_media_368_0",useUnmergedTree=true).performTouchInput { click(center) }
            waitForIdle()
            assertEquals(368,floor)
        }
}
