package com.openfy.player.online

import org.json.JSONObject

data class Thumbnail(val url: String, val width: Int, val height: Int)

data class SongResult(
    val videoId: String,
    val name: String,
    val artistId: String?,
    val artistName: String,
    val duration: Long?,
    /** Smallest first. */
    val thumbnails: List<Thumbnail>,
    /** Empty when unknown. */
    val albumName: String = ""
)

enum class Container(val extension: String, val mimeType: String) {
    M4A("m4a", "audio/mp4"),
    MP3("mp3", "audio/mpeg"),
    WEBM("webm", "audio/webm")
}

/** The audio a plugin found. The URL never leaves the native side. */
class AudioCandidate(
    val url: String,
    /** The plugin's "version": a download goes on only with the same one. */
    val itag: Int,
    val container: Container,
    /** -1 when unknown. */
    val contentLength: Long,
    /** Sent with every request, already filtered. */
    val headers: Map<String, String>,
    /** The only servers the address and its redirects may be on. */
    val hosts: List<String>,
    /** False once the plugin that found it is no longer on. */
    val isCurrent: () -> Boolean = { true }
)

class ResolvedAudio(val duration: Long?, val candidate: AudioCandidate)

data class AudioFile(val audioFile: String, val mimeType: String, val sizeBytes: Long)

data class Download(
    val videoId: String,
    val file: AudioFile,
    val itag: Int,
    val duration: Long?
)

data class ArtistResult(val artistId: String, val name: String, val thumbnails: List<Thumbnail>)

/** An album or a playlist of a search; both open from their playlist id. */
data class CollectionResult(
    val playlistId: String,
    val name: String,
    val artistId: String?,
    val artistName: String,
    val thumbnails: List<Thumbnail>
)

data class SearchResults(
    val songs: List<SongResult>,
    val artists: List<ArtistResult>,
    val albums: List<CollectionResult>,
    val playlists: List<CollectionResult>,
    /** Names of the sections that failed while others worked. */
    val failed: List<String>
)

data class ArtistPage(
    val artistId: String,
    val name: String,
    val thumbnails: List<Thumbnail>,
    val songs: List<SongResult>,
    val albums: List<CollectionResult>
)

/** An album or playlist with all of its tracks. */
data class CollectionPage(
    /** "ALBUM" or "PLAYLIST". */
    val type: String,
    val playlistId: String,
    val name: String,
    val artistId: String?,
    val artistName: String,
    val thumbnails: List<Thumbnail>,
    /** In the original order, each video once. */
    val tracks: List<SongResult>,
    /** Entries left out: removed, private, not free, live or repeated. */
    val skipped: Int,
    val truncated: Boolean,
    val year: Int? = null
)

data class Suggestions(val suggestions: List<String>, val artists: List<ArtistResult>)

/** All methods but [hasAudio] block. NO_PLUGIN when nothing that is on does it. */
interface OnlineSource {
    fun search(query: String): SearchResults
    fun suggest(query: String): Suggestions
    fun artist(artistId: String): ArtistPage
    /** Every track; stops with CANCELLED when [isCancelled]. */
    fun collection(playlistId: String, isCancelled: () -> Boolean): CollectionPage
    fun link(url: String): JSONObject
    fun resolveAudio(request: DownloadRequest, isCancelled: () -> Boolean): ResolvedAudio
    /** Whether songs can be downloaded now. */
    fun hasAudio(): Boolean
}
