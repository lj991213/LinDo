package do_.linux.lindo

import do_.linux.lindo.ui.SIGNATURE_DOCUMENT_URL
import do_.linux.lindo.ui.cachedSignatureSvg
import do_.linux.lindo.ui.isSignatureDocument
import do_.linux.lindo.ui.signatureLoadFailed
import do_.linux.lindo.ui.animatedSignatureDataUrl
import do_.linux.lindo.ui.animationFragment
import do_.linux.lindo.ui.normalizeAndClassifySignature
import do_.linux.lindo.ui.buildSignatureWebViewDocument
import do_.linux.lindo.ui.AnimatedSignatureSlotPool
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
import okio.Buffer
import java.io.File
import kotlin.io.encoding.Base64
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class AndroidAnimatedSignatureTest {
    @Test
    fun onlyTheExactLocalMainFrameGetsOurDocument() {
        assertTrue(isSignatureDocument(SIGNATURE_DOCUMENT_URL, true))
        assertFalse(isSignatureDocument(SIGNATURE_DOCUMENT_URL, false))
        assertFalse(isSignatureDocument("$SIGNATURE_DOCUMENT_URL?other", true))
        assertFalse(isSignatureDocument("https://linux.do/", true))
    }

    @Test
    fun optionalRequestFailuresDoNotReplaceTheAnimationWithFrameOne() {
        assertFalse(signatureLoadFailed("https://appassets.androidplatform.net/favicon.ico", false))
        assertFalse(signatureLoadFailed("https://cdn.example.com/badge.png", false))
        assertFalse(signatureLoadFailed("https://linux.do/uploads/test.svg", false))
        assertTrue(signatureLoadFailed(SIGNATURE_DOCUMENT_URL, true))
        assertTrue(signatureLoadFailed("https://cdn.example.com/anim.svg?v=2", false))
        assertTrue(signatureLoadFailed("https://readme-typing-svg.demolab.com/?lines=Hi", false))
    }

    @Test
    fun cachedImagePreservesTheWholeAnimationAndRejectsErrorPages() {
        val file = File.createTempFile("signature", ".tmp")
        try {
            val svg = """<?xml version="1.0"?>
                <svg xmlns="http://www.w3.org/2000/svg">
                  <circle r="2"><animate attributeName="r" values="2;8;2" dur="1s" repeatCount="indefinite"/></circle>
                </svg>""".trimIndent().encodeToByteArray()
            file.writeBytes(svg)
            assertContentEquals(svg, cachedSignatureSvg(file))
            file.writeText("<html><body><svg>error icon</svg></body></html>")
            assertNull(cachedSignatureSvg(file))
            file.writeBytes(ByteArray(2_097_153))
            assertNull(cachedSignatureSvg(file))
        } finally {
            file.delete()
        }
    }

    @Test
    fun protectedAndExtensionlessImagesCanAnimateWithoutAnotherDownload() {
        val svg = """<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"><animate attributeName="r" values="4;16;4" dur="1s" repeatCount="indefinite"/></circle></svg>"""
        val source = Buffer().writeUtf8(svg)
        val local = assertNotNull(animatedSignatureDataUrl(source))
        assertEquals(svg, source.readUtf8(), "The placeholder decoder still needs the original stream")
        assertEquals(svg, Base64.decode(local.substringAfter(',')).decodeToString())
        for (url in listOf("/uploads/short-url/test.svg", "https://cards.example.com/signature?id=8")) {
            val signature = normalizeAndClassifySignature("""<picture><source srcset="https://cdn.example.com/still.png"><img src="$url" srcset="still.png"></picture>""")
            val doc = buildSignatureWebViewDocument(assertNotNull(signature.animationFragment(local)), true)
            assertTrue(local in doc)
            assertFalse("srcset" in doc || "linux.do" in doc || "still.png" in doc || url in doc)
        }
    }

    @Test
    fun detectsCssButSkipsStaticOversizedAndErrorResponses() {
        fun data(text: String) = animatedSignatureDataUrl(Buffer().writeUtf8(text))
        assertNotNull(data("""<?xml version="1.0"?><svg><style>@keyframes twinkle {to {opacity:0}}</style></svg>"""))
        assertNull(data("<svg><path/></svg>"))
        assertNull(data("<html><svg><animate/></svg></html>"))
        assertNull(data("<svg><animate/>" + " ".repeat(2_097_152) + "</svg>"))
    }

    @Test
    fun waitingSignatureStartsWhenAnotherLeavesAndCancellationDoesNotLeak() = runTest {
        val pool = AnimatedSignatureSlotPool
        val held = List(pool.MAX_ACTIVE_SLOTS) { pool.acquire() }
        try {
            val gone = async { pool.acquire() }
            val waiting = async { pool.acquire() }
            yield()
            assertFalse(waiting.isCompleted)
            gone.cancel()
            pool.release(held.first())
            val next = waiting.await()
            assertEquals(pool.MAX_ACTIVE_SLOTS, pool.activeCountForTest())
            pool.release(next)
        } finally {
            held.forEach(pool::release)
        }
        assertEquals(0, pool.activeCountForTest())
    }
}
