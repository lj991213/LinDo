package do_.linux.lindo

import do_.linux.lindo.ui.SIGNATURE_DOCUMENT_URL
import do_.linux.lindo.ui.cachedSignatureSvg
import do_.linux.lindo.ui.isSignatureDocument
import do_.linux.lindo.ui.signatureLoadFailed
import java.io.File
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
}
