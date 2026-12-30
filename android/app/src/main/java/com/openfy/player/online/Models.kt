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
    val truncated: Boolean
)

data class ArtistHeader(val name: String, val thumbnails: List<Thumbnail>)

interface OnlineSource {
    fun searchSongs(query: String): List<SongResult>
    fun searchArtists(query: String): List<ArtistResult>
    fun searchAlbums(query: String): List<CollectionResult>
    fun searchPlaylists(query: String): List<CollectionResult>
    fun artistHeader(artistId: String): ArtistHeader
    /** Every page, up to [limit] tracks; stops with CANCELLED when [isCancelled]. */
    fun collection(playlistId: String, limit: Int, isCancelled: () -> Boolean): CollectionPage
    fun resolveAudio(videoId: String): ResolvedAudio
    /** User-Agent that the resolved stream URLs expect. */
    fun streamUserAgent(): String
}
