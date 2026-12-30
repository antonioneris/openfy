package com.openfy.player.online

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import kotlin.random.Random

@OptIn(UnstableApi::class)
class PlayerQueue(private val player: Player, private val random: Random = Random.Default) {
    var revision = 0L
        private set
    var shuffle = false
    var upNext = emptyList<QueueItem>()

    /** Picks what follows when the page left nothing, as with the page closed. */
    var suggest: () -> List<QueueItem> = { emptyList() }

    /** Where the car finds the cover of a song. */
    var artwork: (QueueItem) -> Uri? = { null }

    /** The order before [shuffle] was turned on here, as item ids. */
    var original = emptyList<String>()
    private var coverTrack: String? = null
    private var cover: ByteArray? = null

    private fun entry(item: MediaItem): QueueItem = item.localConfiguration!!.tag as QueueItem

    val current get() = player.currentMediaItem?.let(::entry)
    val items get() = List(player.mediaItemCount) { entry(player.getMediaItemAt(it)) }

    fun media(item: QueueItem): MediaItem {
        val metadata = MediaMetadata.Builder().setTitle(item.title).setArtist(item.artist)
            .setAlbumTitle(item.album)
        if (item.trackId == coverTrack) {
            metadata.setArtworkData(cover, MediaMetadata.PICTURE_TYPE_FRONT_COVER)
        }
        artwork(item)?.let(metadata::setArtworkUri)
        val uri = if (item.online) Uri.fromParts("openfy-online", item.videoId, null)
            else Uri.fromParts("openfy-audio", item.audioFile, null)
        val builder = MediaItem.Builder().setMediaId(item.itemId).setUri(uri)
        return builder.setTag(item).setMediaMetadata(metadata.build()).build()
    }

    /** The cover may only be known after the queue was made. */
    fun updateArtwork() {
        val item = player.currentMediaItem ?: return
        val wanted = artwork(entry(item))
        if (wanted != null && wanted != item.mediaMetadata.artworkUri) {
            player.replaceMediaItem(player.currentMediaItemIndex, media(entry(item)))
        }
    }

    fun setCover(track: String, bytes: ByteArray?) {
        coverTrack = track
        cover = bytes
        val item = current ?: return
        if (item.trackId == track) player.replaceMediaItem(player.currentMediaItemIndex, media(item))
    }

    /** The songs of media items made here by [media]. */
    fun load(media: List<MediaItem>, index: Int, position: Long) {
        original = emptyList()
        var next = media.map(::entry)
        var start = index.coerceAtLeast(0)
        if (shuffle && next.size > 1) {
            original = next.map { it.itemId }
            next = shuffledFrom(next, start)
            start = 0
        }
        replace(next, start, position.coerceAtLeast(0), player.playWhenReady)
    }

    private fun shuffledFrom(list: List<QueueItem>, index: Int): List<QueueItem> =
        listOf(list[index]) + list.filterIndexed { i, _ -> i != index }.shuffled(random)

    /** Shuffles what is around the current song, or puts it back in order, without a cut. */
    fun reorder(on: Boolean) {
        shuffle = on
        val now = current ?: return
        val list = items
        if (on) {
            original = list.map { it.itemId }
            replace(shuffledFrom(list, player.currentMediaItemIndex), 0, 0, false)
            return
        }
        val places = original.withIndex().associate { it.value to it.index }
        original = emptyList()
        // The page may have changed the queue since then.
        if (places.size != list.size || list.any { it.itemId !in places }) return
        val ordered = list.sortedBy { places[it.itemId] }
        replace(ordered, ordered.indexOf(now), 0, false)
    }

    /** Shows a queue without preparing it, so nothing is read or downloaded before a play. */
    fun restore(value: SavedPlayback) {
        shuffle = value.shuffle
        original = value.original
        player.setMediaItems(value.items.map(::media), value.index, value.position)
        revision++
    }

    /** A song played while it downloaded now has a file and its place in the library. */
    fun downloaded(videoId: String, audioFile: String, trackId: String) {
        items.forEachIndexed { index, item ->
            if (item.videoId == videoId && item.audioFile.isEmpty()) {
                player.replaceMediaItem(index, media(item.copy(audioFile = audioFile, trackId = trackId)))
                revision++
            }
        }
    }

    fun replace(items: List<QueueItem>, index: Int, position: Long, play: Boolean) {
        if (index !in items.indices && !(items.isEmpty() && index == -1)) Validation.invalid("index")
        val previous = this.items
        // The page does not know how a song is read, and another address would cut the sound.
        val online = previous.filter { it.online }.associateBy { it.itemId }
        val next = if (online.isEmpty()) items else items.map { item ->
            val known = online[item.itemId]
            when {
                known == null || known.videoId != item.videoId -> item
                item.audioFile.isEmpty() -> known
                else -> item.copy(online = true)
            }
        }
        val keep = current != null && current?.itemId == next.getOrNull(index)?.itemId
        upNext = emptyList()
        if (previous != next) revision++
        if (keep) {
            if (previous == next) return
            val old = player.currentMediaItemIndex
            if (old + 1 < previous.size) player.removeMediaItems(old + 1, previous.size)
            if (old > 0) player.removeMediaItems(0, old)
            if (index > 0) player.addMediaItems(0, next.take(index).map(::media))
            if (index + 1 < next.size) player.addMediaItems(next.drop(index + 1).map(::media))
            if (current != next[index]) {
                player.replaceMediaItem(index, media(next[index]))
            }
            return
        }
        if (next.isEmpty()) {
            player.pause()
            player.stop()
            player.clearMediaItems()
            return
        }
        player.setMediaItems(next.map(::media), index, position)
        player.playWhenReady = play
        player.prepare()
    }

    fun previous() {
        if (current == null) return
        val index = player.currentMediaItemIndex
        val target = when {
            player.currentPosition > 3000 -> index
            index > 0 -> index - 1
            player.repeatMode == Player.REPEAT_MODE_ALL -> player.mediaItemCount - 1
            else -> index
        }
        player.seekTo(target, 0)
    }

    fun next() {
        if (current == null) return
        val index = player.currentMediaItemIndex
        when {
            index + 1 < player.mediaItemCount -> player.seekTo(index + 1, 0)
            player.repeatMode == Player.REPEAT_MODE_ALL -> {
                if (shuffle) restartShuffled() else player.seekTo(0, 0)
            }
            else -> advance()
        }
    }

    fun advance(): Boolean {
        if (shuffle || player.repeatMode != Player.REPEAT_MODE_OFF) return false
        val next = upNext.ifEmpty { suggest() }.ifEmpty { return false }
        replace(next, 0, 0, player.playWhenReady)
        if (player.playbackState == Player.STATE_ENDED) player.seekTo(0, 0)
        return true
    }

    fun restartShuffled() {
        val before = revision
        val order = items
        val shuffled = order.shuffled(random)
        val next = if (shuffled == order && order.size > 1) order.drop(1) + order.first() else shuffled
        replace(next, 0, 0, player.playWhenReady)
        if (revision == before) revision++
        if (player.currentPosition != 0L) player.seekTo(0, 0)
    }

    fun duration(): Long {
        val duration = player.duration
        return if (duration == C.TIME_UNSET) ((current?.duration ?: 0.0) * 1000).toLong() else duration
    }
}
