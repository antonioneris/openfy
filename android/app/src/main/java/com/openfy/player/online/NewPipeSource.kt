package com.openfy.player.online

import org.schabi.newpipe.extractor.Image
import org.schabi.newpipe.extractor.InfoItem
import org.schabi.newpipe.extractor.MediaFormat
import org.schabi.newpipe.extractor.NewPipe
import org.schabi.newpipe.extractor.ServiceList
import org.schabi.newpipe.extractor.channel.ChannelInfoItem
import org.schabi.newpipe.extractor.downloader.Downloader
import org.schabi.newpipe.extractor.exceptions.ParsingException
import org.schabi.newpipe.extractor.localization.ContentCountry
import org.schabi.newpipe.extractor.localization.Localization
import org.schabi.newpipe.extractor.playlist.PlaylistInfoItem
import org.schabi.newpipe.extractor.search.SearchExtractor
import org.schabi.newpipe.extractor.services.youtube.YoutubeParsingHelper
import org.schabi.newpipe.extractor.services.youtube.linkHandler.YoutubeSearchQueryHandlerFactory
import org.schabi.newpipe.extractor.stream.AudioStream
import org.schabi.newpipe.extractor.stream.AudioTrackType
import org.schabi.newpipe.extractor.stream.DeliveryMethod
import org.schabi.newpipe.extractor.stream.StreamInfoItem

/** The only class that talks to NewPipeExtractor about content. */
class NewPipeSource(downloader: Downloader) : OnlineSource {

    init {
        // English on purpose: the extractor recognises restrictions and bot checks by the
        // English wording of YouTube's reasons.
        NewPipe.init(downloader, LOCALIZATION, ContentCountry("BR"))
    }

    override fun streamUserAgent(): String = YoutubeParsingHelper.getVisionOsUserAgent(LOCALIZATION)

    override fun searchSongs(query: String): List<SongResult> =
        search(query, YoutubeSearchQueryHandlerFactory.MUSIC_SONGS) { (it as? StreamInfoItem)?.let(::toSong) }

    override fun searchArtists(query: String): List<ArtistResult> =
        search(query, YoutubeSearchQueryHandlerFactory.MUSIC_ARTISTS) { item ->
            val artistId = ARTIST_ID.find(item.url)?.value
            if (item !is ChannelInfoItem || artistId == null) null
            else ArtistResult(artistId, item.name, thumbnails(item.thumbnails))
        }

    override fun searchAlbums(query: String): List<CollectionResult> =
        search(query, YoutubeSearchQueryHandlerFactory.MUSIC_ALBUMS, ::toListing)

    override fun searchPlaylists(query: String): List<CollectionResult> =
        search(query, YoutubeSearchQueryHandlerFactory.MUSIC_PLAYLISTS, ::toListing)

    /** The first page of one YouTube Music filter. */
    private fun <T : Any> search(query: String, filter: String, convert: (InfoItem) -> T?): List<T> {
        val extractor = ServiceList.YouTube.getSearchExtractor(query, listOf(filter), "")
        val page = try {
            extractor.fetchPage()
            extractor.initialPage
        } catch (nothing: SearchExtractor.NothingFoundException) {
            return emptyList()
        }
        val results = page.items.mapNotNull { convert(it) }
        val errors = page.errors
        // Every item failing to parse is a broken extractor, not an empty search.
        if (results.isEmpty() && errors.isNotEmpty()) {
            throw OnlineException(ErrorCode.EXTRACTOR_OUTDATED, ErrorData(detail = Errors.describe(errors.first())))
        }
        return results
    }

    private fun toSong(item: StreamInfoItem): SongResult? {
        val videoId = VIDEO_ID.find(item.url)?.groupValues?.get(1) ?: return null
        val uploaderUrl: String? = item.uploaderUrl
        val uploaderName: String? = item.uploaderName
        return SongResult(
            videoId = videoId,
            name = item.name,
            artistId = uploaderUrl?.let { ARTIST_ID.find(it)?.value },
            artistName = uploaderName.orEmpty(),
            duration = item.duration.takeIf { it > 0 },
            thumbnails = thumbnails(item.thumbnails)
        )
    }

    private fun toListing(item: InfoItem): CollectionResult? {
        if (item !is PlaylistInfoItem) return null
        val playlistId = PLAYLIST_ID.find(item.url)?.groupValues?.get(1) ?: return null
        val uploaderUrl: String? = item.uploaderUrl
        val uploaderName: String? = item.uploaderName
        return CollectionResult(
            playlistId = playlistId,
            name = item.name,
            artistId = uploaderUrl?.let { ARTIST_ID.find(it)?.value },
            artistName = uploaderName.orEmpty(),
            thumbnails = thumbnails(item.thumbnails)
        )
    }

    private fun thumbnails(images: List<Image>): List<Thumbnail> = images
        .map { Thumbnail(it.url, maxOf(it.width, 0), maxOf(it.height, 0)) }
        .sortedBy { it.width.toLong() * it.height }

    override fun artistHeader(artistId: String): ArtistHeader {
        val extractor = ServiceList.YouTube.getChannelExtractor("https://www.youtube.com/channel/$artistId")
        extractor.fetchPage()
        val avatars = try {
            thumbnails(extractor.avatars)
        } catch (error: ParsingException) {
            emptyList()
        }
        // Music artist channels are the automatic "Name - Topic" ones.
        return ArtistHeader(extractor.name.removeSuffix(" - Topic"), avatars)
    }

    override fun resolveAudio(videoId: String): ResolvedAudio {
        val extractor = ServiceList.YouTube.getStreamExtractor("https://www.youtube.com/watch?v=$videoId")
        extractor.fetchPage()
        val duration = try {
            extractor.length.takeIf { it > 0 }
        } catch (error: Exception) {
            null
        }
        return ResolvedAudio(duration, extractor.audioStreams.mapNotNull { toCandidate(it) })
    }

    private fun toCandidate(stream: AudioStream): AudioCandidate? {
        if (!stream.isUrl || stream.deliveryMethod != DeliveryMethod.PROGRESSIVE_HTTP) return null
        val container = when (stream.format) {
            MediaFormat.M4A -> Container.M4A
            MediaFormat.WEBMA, MediaFormat.WEBMA_OPUS -> Container.WEBM
            else -> return null
        }
        val track: AudioTrackType? = stream.audioTrackType
        return AudioCandidate(
            url = stream.content,
            itag = stream.itag,
            container = container,
            bitrate = stream.averageBitrate,
            contentLength = stream.itagItem?.contentLength ?: -1L,
            original = track == null || track == AudioTrackType.ORIGINAL
        )
    }

    private companion object {
        val LOCALIZATION: Localization = Localization("en", "GB")
        val VIDEO_ID = Regex("[?&]v=([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])")
        val ARTIST_ID = Regex("UC[A-Za-z0-9_-]{22}")
        val PLAYLIST_ID = Regex("[?&]list=([A-Za-z0-9_-]{2,128})(?![A-Za-z0-9_-])")
    }
}
