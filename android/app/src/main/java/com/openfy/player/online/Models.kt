package com.openfy.player.online

data class Thumbnail(val url: String, val width: Int, val height: Int)

data class SongResult(
    val videoId: String,
    val name: String,
    val artistId: String?,
    val artistName: String,
    val duration: Long?,
    /** Smallest first. */
    val thumbnails: List<Thumbnail>
)

enum class Container(val extension: String, val mimeType: String) {
    M4A("m4a", "audio/mp4"),
    WEBM("webm", "audio/webm")
}

/** One audio stream offered by the extractor. The URL never leaves the native side. */
class AudioCandidate(
    val url: String,
    val itag: Int,
    val container: Container,
    val bitrate: Int,
    /** -1 when unknown. */
    val contentLength: Long,
    /** False for dubbed, described or secondary audio tracks. */
    val original: Boolean = true
)

class ResolvedAudio(val duration: Long?, val candidates: List<AudioCandidate>)

data class AudioFile(val audioFile: String, val mimeType: String, val sizeBytes: Long)

data class Download(
    val videoId: String,
    val file: AudioFile,
    val itag: Int,
    val duration: Long?
)

interface OnlineSource {
    fun searchSongs(query: String): List<SongResult>
    fun resolveAudio(videoId: String): ResolvedAudio
    /** User-Agent that the resolved stream URLs expect. */
    fun streamUserAgent(): String
}
