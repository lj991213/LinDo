package do_.linux.lindo.ui

import kotlinx.coroutines.Job
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

private val UNFINISHED_UPLOAD_PLACEHOLDER_RE = Regex(
    """!?\[正在上传[^\]]*\]\((?:uploading-[a-zA-Z0-9_-]+|uploading://pending-[a-zA-Z0-9_-]+)\)|!?\[Uploading:\s*[^\]]+\]\(\)""",
    RegexOption.IGNORE_CASE
)

private val UNFINISHED_UPLOAD_PLACEHOLDER_STRIP_RE = Regex(
    """\n?!?\[正在上传[^\]]*\]\((?:uploading-[a-zA-Z0-9_-]+|uploading://pending-[a-zA-Z0-9_-]+)\)\n?|\n?!?\[Uploading:\s*[^\]]+\]\(\)\n?""",
    RegexOption.IGNORE_CASE
)

internal const val UPLOAD_IN_PROGRESS_SUBMIT_BLOCK_HINT =
    "附件仍在上传，请等待完成或取消上传后再发送"

internal const val UPLOAD_ABORT_CONFIRM_TITLE =
    "中止正在上传的附件？"

internal const val UPLOAD_ABORT_CONFIRM_DETAIL =
    "图片/附件正在上传，返回将中止本次上传（已输入的文字草稿会保留）。"

internal const val UPLOAD_ABORT_CONFIRM_BUTTON =
    "中止上传并返回"

internal const val UPLOAD_ABORT_WAIT_BUTTON =
    "继续等待"

internal fun hasUnfinishedUploadPlaceholder(raw: String): Boolean =
    raw.isNotEmpty() && UNFINISHED_UPLOAD_PLACEHOLDER_RE.containsMatchIn(raw)

internal fun stripUnfinishedUploadPlaceholders(raw: String): String {
    if (raw.isEmpty() || !hasUnfinishedUploadPlaceholder(raw)) return raw
    return raw
        .replace(UNFINISHED_UPLOAD_PLACEHOLDER_STRIP_RE) { match ->
            val v = match.value
            if (v.startsWith("\n") && v.endsWith("\n")) "\n" else ""
        }
        .replace(Regex("\n{3,}"), "\n\n")
}

internal class MarkdownUploadController {
    private val cancelEpoch = AtomicInteger(0)
    private val activeJobs = CopyOnWriteArrayList<Job>()

    internal var onStripAndReset: (() -> Unit)? = null

    fun currentEpoch(): Int = cancelEpoch.get()

    fun registerJob(job: Job) {
        activeJobs.add(job)
    }

    fun unregisterJob(job: Job) {
        activeJobs.remove(job)
    }

    fun abortAll() {
        cancelEpoch.incrementAndGet()
        val jobs = activeJobs.toList()
        activeJobs.clear()
        jobs.forEach { runCatching { it.cancel() } }
        onStripAndReset?.invoke()
    }
}
