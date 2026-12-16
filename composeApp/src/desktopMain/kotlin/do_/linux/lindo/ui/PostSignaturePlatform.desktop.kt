package do_.linux.lindo.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import coil3.request.ImageRequest

internal actual fun ImageRequest.Builder.configureSignatureAnimation(
    allowAnimated: Boolean
): ImageRequest.Builder = this

@Composable
internal actual fun PlatformAnimatedSvgSignatureBox(
    htmlDocument: String,
    isDark: Boolean,
    primaryLinkUrl: String?,
    onOpenLink: (String) -> Unit,
    onAnimationFailed: () -> Unit,
    fallbackContent: @Composable () -> Unit,
    modifier: Modifier
) {
    fallbackContent()
}
