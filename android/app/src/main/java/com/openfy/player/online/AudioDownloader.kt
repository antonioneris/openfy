package com.openfy.player.online

import java.io.Closeable
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.URL

/** Where the partial file is written. Replaceable to simulate a full disk. */
interface AudioSink : Closeable {
    fun write(buffer: ByteArray, length: Int)
    fun sync()
}

class FileAudioSink(file: File) : AudioSink {
    private val stream = FileOutputStream(file, true)
    override fun write(buffer: ByteArray, length: Int) = stream.write(buffer, 0, length)
    override fun sync() = stream.fd.sync()
    override fun close() = stream.close()
}

/**
 * Downloads one audio stream in ranged requests into "<name>.part", renaming it
 * only when complete. An expired or refused URL is resolved again, twice at most.
 */
class AudioDownloader(
    private val http: AudioHttp,
    private val store: AudioStore,
    private val freeSpace: () -> Long,
    private val openSink: (File) -> AudioSink = { FileAudioSink(it) },
    private val chunkSize: Long = 1L shl 20
) {
    private class ExpiredUrl(val status: Int) : Exception()
    private class SizeChanged : Exception()

    /** Progress of the current call. */
    private class State(val abort: Abort, val onProgress: (Long, Long) -> Unit) {
        var candidate: AudioCandidate? = null
        /** Whether the activation of the first resolution still lasts. */
        var owner: (() -> Boolean)? = null
        var part: File? = null
        var offset = 0L
        var total = -1L
        var attempts = 0
        var restarts = 0

        fun data(status: Int? = null, detail: String? = null) = ErrorData(
            detail = detail,
            httpStatus = status,
            itag = candidate?.itag,
            bytes = offset,
            totalBytes = total.takeIf { it > 0 },
            attempts = attempts
        )

        fun restart() {
            part?.delete()
            offset = 0L
            total = -1L
        }
    }

    fun download(
        videoId: String,
        resolve: () -> ResolvedAudio,
        abort: Abort = Abort(),
        onProgress: (bytes: Long, totalBytes: Long) -> Unit = { _, _ -> }
    ): Download {
        val state = State(abort, onProgress)
        var finished = false
        try {
            store.ensureDirectory()
            while (true) {
                checkCancelled(state)
                state.attempts++
                val resolved = resolve()
                val candidate = resolved.candidate
                if (state.owner == null) state.owner = candidate.isCurrent
                checkCancelled(state)
                val name = store.nameFor(videoId, candidate.container)
                adopt(state, candidate, store.partFor(name))
                try {
                    transfer(state, candidate)
                } catch (expired: ExpiredUrl) {
                    if (state.attempts >= MAX_ATTEMPTS) {
                        throw OnlineException(ErrorCode.EXTRACTOR_OUTDATED, state.data(expired.status, "audio URL refused"))
                    }
                    continue
                } catch (changed: SizeChanged) {
                    if (state.restarts++ >= 1 || state.attempts >= MAX_ATTEMPTS) {
                        throw OnlineException(ErrorCode.INTERRUPTED, state.data(detail = "file size changed"))
                    }
                    state.restart()
                    continue
                }
                checkCancelled(state)
                val file = publish(state, name)
                finished = true
                store.writeMeta(name, candidate.itag, resolved.duration)
                return Download(videoId, file, candidate.itag, resolved.duration)
            }
        } catch (error: Exception) {
            // Closing the connection to cancel surfaces as a network failure.
            checkCancelled(state)
            throw Errors.map(error, state.data())
        } finally {
            if (!finished) state.part?.delete()
        }
    }

    /** A resumed file must keep the same format, version and total size. */
    private fun adopt(state: State, candidate: AudioCandidate, part: File) {
        val previous = state.candidate
        val sizeDiffers = state.total > 0 && candidate.contentLength > 0 && candidate.contentLength != state.total
        if (previous == null || previous.itag != candidate.itag || previous.container != candidate.container ||
            sizeDiffers) {
            state.restart()
            state.part = part
            state.part?.delete()
        }
        state.candidate = candidate
    }

    private fun checkCancelled(state: State) {
        if (state.abort.isAborted) throw OnlineException(ErrorCode.CANCELLED, state.data())
        // A download belongs to the plugin it started with: it starts over with another.
        if (state.owner?.invoke() == false) {
            throw OnlineException(ErrorCode.NO_PLUGIN, state.data(detail = "plugin changed"))
        }
    }

    private fun transfer(state: State, candidate: AudioCandidate) {
        var sink: AudioSink? = null
        try {
            while (state.total < 0 || state.offset < state.total) {
                checkCancelled(state)
                var end = state.offset + chunkSize - 1
                if (state.total > 0) end = minOf(end, state.total - 1)
                open(state, candidate, "bytes=${state.offset}-$end").use { response ->
                    val length = lengthOf(state, candidate, response, end)
                    val output = sink ?: writing(state) { openSink(state.part!!) }.also { sink = it }
                    copy(state, response, output, length)
                }
            }
            val output = sink
            if (output != null) writing(state) { output.sync() }
        } finally {
            sink?.close()
        }
    }

    /** Follows redirects by hand, refusing any hop outside the plugin's servers. */
    private fun open(state: State, candidate: AudioCandidate, range: String): AudioResponse {
        val headers = candidate.headers.filterKeys {
            !it.equals("Range", ignoreCase = true) && !it.equals("Accept-Encoding", ignoreCase = true)
        } + mapOf("Range" to range, "Accept-Encoding" to "identity")
        var url = candidate.url
        repeat(MAX_REDIRECTS + 1) {
            val checked = PluginHttp.publicUrl(url)
            if (checked == null || !PluginHttp.allowed(checked, candidate.hosts)) {
                throw OnlineException(ErrorCode.EXTRACTOR_OUTDATED, state.data(detail = "audio host not allowed"))
            }
            val response = http.get(url, headers, state.abort)
            if (response.status !in REDIRECTS) return response
            val location = response.use { it.header("Location") }
                ?: throw OnlineException(ErrorCode.INTERRUPTED, state.data(response.status, "redirect without location"))
            url = URL(URL(url), location).toString()
        }
        throw OnlineException(ErrorCode.INTERRUPTED, state.data(detail = "too many redirects"))
    }

    /** Checks status, Content-Range and total, and returns how many bytes must follow. */
    private fun lengthOf(state: State, candidate: AudioCandidate, response: AudioResponse, end: Long): Long {
        val status = response.status
        val total: Long
        val length: Long
        when {
            status == 206 -> {
                val match = CONTENT_RANGE.matchEntire(response.header("Content-Range")?.trim().orEmpty())
                    ?: throw OnlineException(ErrorCode.INTERRUPTED, state.data(status, "bad Content-Range"))
                val (first, last, size) = match.destructured
                total = size.toLong()
                length = last.toLong() - first.toLong() + 1
                if (first.toLong() != state.offset || length <= 0 || last.toLong() > end || last.toLong() >= total) {
                    throw OnlineException(ErrorCode.INTERRUPTED, state.data(status, "unexpected Content-Range"))
                }
            }
            // The range was ignored and the whole file follows: only usable from the beginning.
            status == 200 -> {
                if (state.offset != 0L) throw SizeChanged()
                total = response.header("Content-Length")?.toLongOrNull() ?: -1L
                if (total <= 0) throw OnlineException(ErrorCode.INTERRUPTED, state.data(status, "no Content-Length"))
                length = total
            }
            status == 403 || status == 404 || status == 410 -> throw ExpiredUrl(status)
            status == 429 -> throw OnlineException(ErrorCode.RATE_LIMITED, state.data(status))
            status >= 500 -> throw OnlineException(ErrorCode.INTERRUPTED, state.data(status, "server error"))
            else -> throw OnlineException(ErrorCode.EXTRACTOR_OUTDATED, state.data(status, "unexpected status"))
        }
        if (state.total > 0 && total != state.total) throw SizeChanged()
        if (state.total < 0) {
            if (candidate.contentLength > 0 && total != candidate.contentLength) {
                throw OnlineException(ErrorCode.INTERRUPTED, state.data(status, "size differs from the extractor"))
            }
            state.total = total
            if (freeSpace() < total + SPACE_MARGIN) {
                throw OnlineException(ErrorCode.NO_SPACE, state.data(detail = "not enough free space"))
            }
        }
        return length
    }

    private fun copy(
        state: State,
        response: AudioResponse,
        sink: AudioSink,
        length: Long
    ) {
        val buffer = ByteArray(BUFFER_SIZE)
        var remaining = length
        while (remaining > 0) {
            checkCancelled(state)
            val read = response.body.read(buffer, 0, minOf(remaining, buffer.size.toLong()).toInt())
            if (read < 0) throw OnlineException(ErrorCode.INTERRUPTED, state.data(response.status, "response ended early"))
            writing(state) { sink.write(buffer, read) }
            remaining -= read
            state.offset += read
            state.onProgress(state.offset, state.total)
        }
    }

    /** Failures of the disk, which must not be reported as network failures. */
    private fun <T> writing(state: State, block: () -> T): T = try {
        block()
    } catch (error: IOException) {
        val code = if (Errors.isNoSpace(error)) ErrorCode.NO_SPACE else ErrorCode.UNKNOWN
        throw OnlineException(code, state.data(detail = Errors.describe(error)), error)
    }

    private fun publish(state: State, name: String): AudioFile {
        val part = state.part!!
        val target = store.resolve(name)
        if (part.length() != state.total) {
            throw OnlineException(ErrorCode.INTERRUPTED, state.data(detail = "incomplete file"))
        }
        // rename(2) inside one folder is atomic and replaces any leftover.
        if (!part.renameTo(target)) {
            throw OnlineException(ErrorCode.UNKNOWN, state.data(detail = "rename failed"))
        }
        return store.get(name)
    }

    private companion object {
        const val MAX_ATTEMPTS = 3
        const val MAX_REDIRECTS = 5
        const val BUFFER_SIZE = 64 * 1024
        const val SPACE_MARGIN = 16L * 1024 * 1024
        val REDIRECTS = setOf(301, 302, 303, 307, 308)
        val CONTENT_RANGE = Regex("""bytes (\d{1,18})-(\d{1,18})/(\d{1,18})""")
    }
}
