package do_.linux.lindo

import do_.linux.lindo.core.render.*
import kotlin.test.*

class InlineReplyPreviewTest {
    @Test fun lightboxUsesSmallPublicThumbnailWithoutRewritingActualText() {
        val preview = inlineReplyPreview("""<p>这张图片怎么发？</p><div class="lightbox-wrapper">
          <a class="lightbox" href="/original.png"><img src="/normal.png" srcset="/large.png 2x, /thumb.png 1x"/>
          <span>IMG_987.jpg 3 MB</span></a></div><img class="emoji" alt=":wave:" src="/emoji.png">""")
        assertEquals("这张图片怎么发？ :wave:", preview.text)
        assertEquals("https://linux.do/thumb.png",preview.media.single().poster)
    }
    @Test fun privatePartsAndDecorationsCannotLeakIntoPreview() {
        val preview = inlineReplyPreview("""<aside class="quote"><img src="/quoted.png"></aside>
          <img class="avatar" src="/user.png"><span class="spoiler">secret<img src="/secret.png"></span>
          <details><summary>提示</summary><video poster="/hidden.jpg"></video></details>
          <img src="javascript:evil()"><img src="https://linux.do.other.example/a.jpg">
          <img src="https://linux.do@other.example/secret.png">""")
        assertFalse(preview.text.contains("secret"))
        assertTrue(preview.media.none { it.poster != null })
    }
    @Test fun mixedMediaPosterAudioAndAttachmentDoNotStartPlayback() {
        val preview = inlineReplyPreview("""<video poster="//cdn.ldstatic.com/v.webp"><source src="/v.mp4"></video>
          <audio src="/music.m4a"></audio><a class="attachment" href="/f.pdf?token=hidden">截图说明.pdf</a>""")
        assertEquals(listOf(ReplyMediaKind.VIDEO, ReplyMediaKind.AUDIO, ReplyMediaKind.FILE),preview.media.map { it.kind })
        assertEquals("https://cdn.ldstatic.com/v.webp",preview.media.first().poster)
        assertTrue(preview.media.drop(1).all { it.poster == null })
        assertEquals("截图说明.pdf",preview.media.last().label)
        assertTrue(preview.text.isBlank())
    }
    @Test fun galleryIsBoundedAndOnlyExposesKnownPreviewUrls() {
        val p = inlineReplyPreview((1..9).joinToString("") { """<img data-src="/image$it.jpg">""" })
        assertEquals(3,p.media.size)
        assertEquals(6,p.more)
        assertEquals("https://linux.do/image1.jpg", p.media.first().poster)
        assertTrue(p.text.isBlank())
        assertEquals("图片",postPreviewText("<img src='/one.png'>"))
    }
    @Test fun placeholdersAndEmbedsRemainUnderstandable() {
        val p=inlineReplyPreview("""<div class="video-placeholder-container" data-video-src="/v.mp4" data-thumbnail-src="/poster.jpg"></div>
            <iframe src="https://example.org/frame"></iframe>""")
        assertEquals(ReplyMediaKind.VIDEO,p.media[0].kind)
        assertEquals("https://linux.do/poster.jpg",p.media[0].poster)
        assertEquals("example.org",p.media[1].label)
        assertEquals("IMG_1234", inlineReplyPreview("[IMG_1234]").media.single().label)
    }

    @Test fun realDiscourseSrcsetWithoutDensityChooses1xAndSkipsInvalidFragments() {
        val p = inlineReplyPreview("""<img src="#bad name"><iframe src="#bad name"></iframe>
          <img src="//cdn3.ldstatic.com/optimized/4X/f_2_230x500.jpeg"
          srcset="//cdn3.ldstatic.com/optimized/4X/f_2_460x1000.jpeg 2x, //cdn3.ldstatic.com/optimized/4X/f_2_230x500.jpeg, //cdn3.ldstatic.com/optimized/4X/f_2_345x750.jpeg 1.5x">""")
        assertNull(p.media.first().poster)
        assertEquals("https://cdn3.ldstatic.com/optimized/4X/f_2_230x500.jpeg",p.media.last().poster)
    }
}
