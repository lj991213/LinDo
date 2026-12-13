package do_.linux.lindo.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import do_.linux.lindo.core.render.InlineReplyPreview
import do_.linux.lindo.core.render.ReplyMedia
import do_.linux.lindo.core.render.ReplyMediaKind
import do_.linux.lindo.ui.components.LinDoIcons

// Keep the enclosing row's jump-to-floor action. Use the inline source only, never the lightbox target or the media stream.
@Composable
internal fun InlineReplyMedia(preview: InlineReplyPreview, postId: Int) {
    val palette = LocalPalette.current
    Row(Modifier.fillMaxWidth().padding(top = 6.dp, bottom = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        preview.media.forEachIndexed { index, item ->
            val extra = if (index == preview.media.lastIndex) preview.more else 0
            val single = preview.media.size == 1
            val shape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(8.dp)
            val isVisual = item.kind == ReplyMediaKind.IMAGE || item.kind == ReplyMediaKind.VIDEO
            val limit = if (!isVisual) 218.dp else if (single) 112.dp else 84.dp
            val height = if (single && item.kind == ReplyMediaKind.IMAGE) 92.dp else 68.dp
            Box(Modifier.weight(if (item.kind == ReplyMediaKind.AUDIO && preview.media.size == 2) .64f else 1f, fill = false).widthIn(max = limit)
                .heightIn(min = if (isVisual) height else 36.dp)
                .testTag("reply_media_${postId}_$index").clip(shape)
                .background(palette.subtleSurface).border(0.5.dp, palette.hairline, shape)
                .semantics {
                    contentDescription = item.label + if (extra > 0) "，另有 $extra 项" else ""
                }, contentAlignment = Alignment.Center) {
                if (isVisual) {
                    Box(Modifier.fillMaxWidth().height(height), contentAlignment = Alignment.Center) {
                        ReplyPoster(item)
                    }
                } else {
                    MediaLabel(item)
                }
                if (extra > 0) {
                    Box(Modifier.matchParentSize().background(Color.Black.copy(alpha = .54f)), contentAlignment = Alignment.Center) {
                        Text("+$extra", fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = Color.White)
                    }
                }
            }
        }
    }
}

@Composable
private fun MediaLabel(item: ReplyMedia) {
    val p = LocalPalette.current
    Row(Modifier.padding(horizontal = 9.dp, vertical = 5.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        if (item.kind == ReplyMediaKind.AUDIO) {
            Waveform(p.accent)
        } else Icon(if (item.kind == ReplyMediaKind.EMBED) LinDoIcons.ExternalLink else LinDoIcons.Paperclip,
            null, Modifier.size(15.dp), tint = p.accent)
        Text(item.label, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, color = p.inkBody)
    }
}

@Composable
private fun PlayMark() {
    Canvas(Modifier.size(26.dp).background(Color.Black.copy(alpha = .56f), CircleShape)) {
        val w = size.width
        drawPath(Path().apply {
            moveTo(.4f*w, .29f*w)
            lineTo(.72f*w, .5f*w)
            lineTo(.4f*w, .71f*w)
            close()
        }, Color.White)
    }
}

@Composable
internal fun ReplyPreviewMark(item: ReplyMedia) {
    val palette = LocalPalette.current
    val shape = if (palette.isLightweight) RectangleShape else RoundedCornerShape(6.dp)
    Box(Modifier.size(34.dp).clip(shape).background(palette.subtleSurface)
        .semantics { contentDescription = if (item.kind == ReplyMediaKind.IMAGE) "原楼缩略图" else item.label },
        contentAlignment = Alignment.Center) {
        when (item.kind) {
            ReplyMediaKind.IMAGE, ReplyMediaKind.VIDEO -> ReplyPoster(item)
            ReplyMediaKind.AUDIO -> Waveform(palette.accent)
            ReplyMediaKind.FILE -> Icon(LinDoIcons.Paperclip, null, Modifier.size(16.dp), palette.accent)
            ReplyMediaKind.EMBED -> Icon(LinDoIcons.ExternalLink, null, Modifier.size(16.dp), palette.accent)
        }
    }
}

@Composable
private fun ReplyPoster(item: ReplyMedia) {
    var loaded by remember(item.poster) { mutableStateOf(false) }
    if (!loaded && item.kind == ReplyMediaKind.IMAGE) {
        Icon(LinDoIcons.Image, null, Modifier.size(20.dp), tint = LocalPalette.current.inkTertiary)
    }
    item.poster?.let { url ->
        AsyncImage(model = url, contentDescription = null, contentScale = ContentScale.Crop,
            alignment = Alignment.TopCenter, modifier = Modifier.fillMaxSize(),
            onSuccess = { loaded = true }, onError = { loaded = false })
    }
    if (item.kind == ReplyMediaKind.VIDEO) PlayMark()
}

@Composable
private fun Waveform(color: Color) {
    Canvas(Modifier.size(18.dp)) {
        listOf(.35f,.7f,1f,.52f,.3f).forEachIndexed { index, amplitude ->
            val h = size.height * amplitude
            drawRoundRect(color, androidx.compose.ui.geometry.Offset(index * size.width / 5f, (size.height - h)/2),
                androidx.compose.ui.geometry.Size(size.width / 9, h), CornerRadius(2.dp.toPx()))
        }
    }
}
