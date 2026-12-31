package com.openfy.player.online

import java.io.FileNotFoundException
import java.io.InterruptedIOException
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * Why a song of the internet did not start. A FileNotFoundException because the player
 * tries other read errors again, and the download already did that.
 */
class OnlinePlayException(val code: ErrorCode) : FileNotFoundException(code.message)

/** Search, albums and playlists of the plugin in the car, and songs played while they download. */
class CarOnline(
    private val catalog: Catalog,
    private val queue: DownloadQueue,
    private val store: AudioStore,
    private val library: CarLibrary,
    private val executor: Executor,
    /** Makes the queue run, now that something is in it. */
    private val startDownloads: () -> Unit,
    private val searchTimeoutMs: Long = 8_000,
    private val playTimeoutMs: Long = 180_000
) {
    private class Recent<V>(private val limit: Int) : LinkedHashMap<String, V>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, V>) = size > limit
    }

    private val searches = Recent<CompletableFuture<SearchResults>>(10)
    private val pages = Recent<CollectionPage>(10)
    private val requests = Recent<DownloadRequest>(6000)
    private val changed = Object()
    private var version = 0L

    /** Called for every change of the download queue. */
    fun onJob() = synchronized(changed) {
        version++
        changed.notifyAll()
    }

    /** The plugin changed: what the old one found is not offered again. */
    fun forget() {
        synchronized(searches) { searches.clear() }
        synchronized(pages) { pages.clear() }
    }

    /** Results for the query, or null when there are none in time; blocks. */
    fun search(query: String): SearchResults? {
        val key = query.trim()
        // Without a way to play them, the car shows only the library.
        if (key.isEmpty() || key.length > 200 || !catalog.hasAudio()) return null
        val future = synchronized(searches) {
            searches.getOrPut(key) { CompletableFuture.supplyAsync({ catalog.search(key) }, executor) }
        }
        return try {
            future.get(searchTimeoutMs, TimeUnit.MILLISECONDS).also { it.songs.forEach { song -> remember(song, "") } }
        } catch (_: TimeoutException) {
            // It goes on, and the same search finds it ready later.
            null
        } catch (_: ExecutionException) {
            synchronized(searches) { searches.remove(key, future) }
            null
        }
    }

    fun nodes(query: String): List<CarNode> {
        val results = search(query) ?: return emptyList()
        val lists = results.albums.take(8).map { list(it, "Álbum") } + results.playlists.take(8).map { list(it, "Playlist") }
        return (results.songs.take(20).map { song(it, "") } + lists).map { it.copy(group = "Na internet") }
    }

    /** null when the id is not one of these; throws OnlineException without a connection. */
    fun children(id: String): List<CarNode>? {
        val listId = listIdOf(id) ?: return null
        if (!catalog.hasAudio()) return emptyList()
        val page = page(listId)
        val all = CarNode(ALL + listId, "Tocar tudo", "${page.tracks.size} músicas", playable = true,
            icon = "car_play", action = offered(action(page)))
        return listOf(all) + page.tracks.map { song(it, listId) }
    }

    fun find(id: String): CarNode? {
        listIdOf(id)?.let { listId ->
            synchronized(searches) { searches.values.toList() }.filter { it.isDone && !it.isCompletedExceptionally }
                .forEach { search ->
                    val found = search.get()
                    found.albums.find { it.playlistId == listId }?.let { return list(it, "Álbum") }
                    found.playlists.find { it.playlistId == listId }?.let { return list(it, "Playlist") }
                }
            return null
        }
        if (id.startsWith(ALL)) return children(LIST + id.removePrefix(ALL))?.first()
        val (place, videoId) = split(id) ?: return null
        val request = synchronized(requests) { requests[videoId] } ?: return null
        return song(request, place)
    }

    /** What to play for an id of this class; null when it is not one. */
    fun queue(id: String): CarQueue? {
        if (id.startsWith(ALL)) {
            val tracks = page(Validation.playlistId(id.removePrefix(ALL))).tracks
            return if (tracks.isEmpty()) null else CarQueue(tracks.map { item(it.videoId) }, 0)
        }
        val (place, videoId) = split(id) ?: return null
        // A song of a search plays alone: what follows is up to autoplay.
        if (place.isEmpty()) return CarQueue(listOf(item(videoId)), 0)
        val tracks = page(place).tracks
        val index = tracks.indexOfFirst { it.videoId == videoId }
        return if (index < 0) null else CarQueue(tracks.map { item(it.videoId) }, index)
    }

    /** The first song of the internet for a spoken request. */
    fun voice(query: String): CarQueue? =
        search(query)?.songs?.firstOrNull()?.let { CarQueue(listOf(item(it.videoId)), 0) }

    /** Queues the song, or the whole album or playlist, for download; false for an unknown id. */
    fun download(id: String): Boolean {
        if (!catalog.hasAudio()) return false
        val listId = listIdOf(id) ?: if (id.startsWith(ALL)) Validation.playlistId(id.removePrefix(ALL)) else null
        if (listId == null) {
            val request = split(id)?.let { (_, videoId) -> synchronized(requests) { requests[videoId] } } ?: return false
            queue.enqueue(listOf(request))
        } else {
            val page = page(listId)
            if (page.tracks.isEmpty()) return false
            queue.enqueue(
                page.tracks.map { request(it, albumOf(page), ownerOf(page)) },
                DownloadCollection(listId, page.type, page.name, page.artistName, cover(page.thumbnails),
                    page.tracks.map { it.videoId })
            )
        }
        startDownloads()
        return true
    }

    /** The song may come from a queue saved before the app was closed. */
    fun remember(item: QueueItem) {
        val videoId = item.videoId ?: return
        synchronized(requests) {
            requests.getOrPut(videoId) {
                DownloadRequest(videoId, item.title, item.artist, item.album, "",
                    item.duration.toLong().takeIf { it > 0 }, true)
            }
        }
    }

    fun coverUrl(videoId: String): String = synchronized(requests) { requests[videoId]?.coverUrl.orEmpty() }

    /** The file of a song, downloading it first when needed. Blocks; an interruption ends the wait. */
    fun audio(videoId: String): String {
        library.current().byVideo[videoId]?.audioFile?.let { if (store.find(it) != null) return it }
        val request = synchronized(requests) { requests[videoId] } ?: throw OnlinePlayException(ErrorCode.NOT_FOUND)
        if (!catalog.hasAudio()) throw OnlinePlayException(ErrorCode.NO_PLUGIN)
        try {
            queue.prefer(videoId)
            queue.enqueue(listOf(request))
        } catch (error: OnlineException) {
            throw OnlinePlayException(error.code)
        }
        startDownloads()
        val deadline = System.nanoTime() + playTimeoutMs * 1_000_000
        try {
            while (true) {
                // The queue reports with its own lock held, so it is never asked with this one.
                val seen = synchronized(changed) { version }
                val job = queue.job(videoId) ?: throw OnlinePlayException(ErrorCode.CANCELLED)
                if (job.state == JobState.DONE) {
                    return job.result?.file?.audioFile ?: throw OnlinePlayException(ErrorCode.NOT_FOUND)
                }
                if (job.state == JobState.FAILED) throw OnlinePlayException(job.error?.code ?: ErrorCode.UNKNOWN)
                // Waiting for a connection or for the service's limit to pass takes too long in a car.
                val wait = if (job.state == JobState.QUEUED) queue.readyIn(videoId) else 0
                if (wait > 15_000) throw OnlinePlayException(job.error?.code ?: ErrorCode.RATE_LIMITED)
                if (System.nanoTime() > deadline) throw OnlinePlayException(ErrorCode.INTERRUPTED)
                synchronized(changed) { if (version == seen) changed.wait(500) }
            }
        } catch (_: InterruptedException) {
            throw InterruptedIOException()
        }
    }

    private fun page(listId: String): CollectionPage {
        synchronized(pages) { pages[listId] }?.let { return it }
        val page = catalog.collection(listId)
        page.tracks.forEach { remember(it, albumOf(page), ownerOf(page)) }
        synchronized(pages) { pages[listId] = page }
        return page
    }

    private fun albumOf(page: CollectionPage) = if (page.type == "ALBUM") page.name else ""

    private fun ownerOf(page: CollectionPage) = if (page.type == "ALBUM") page.artistName else ""

    private fun remember(song: SongResult, album: String, owner: String = "") = synchronized(requests) {
        val known = requests[song.videoId]
        if (known == null || known.coverUrl.isEmpty() || known.album.isEmpty()) {
            requests[song.videoId] = request(song, album, owner)
        }
    }

    private fun request(song: SongResult, album: String, owner: String = "") = DownloadRequest(
        song.videoId, song.name, song.artistName, album.ifEmpty { song.albumName }, cover(song.thumbnails),
        song.duration, true, owner
    )

    private fun cover(items: List<Thumbnail>) = items.lastOrNull()?.url?.takeIf(Validation::isImageUrl).orEmpty()

    private fun item(videoId: String): QueueItem {
        library.current().byVideo[videoId]?.let { return CarTree.item(it) }
        val request = synchronized(requests) { requests[videoId] } ?: throw OnlineException(ErrorCode.NOT_FOUND)
        return QueueItem(UUID.randomUUID().toString(), "online:$videoId", "", request.title, request.artist,
            request.album, request.duration?.toDouble() ?: 0.0, videoId, true)
    }

    private fun song(song: SongResult, place: String): CarNode {
        val request = synchronized(requests) { requests[song.videoId] } ?: request(song, "")
        return song(request, place)
    }

    private fun song(request: DownloadRequest, place: String) = CarNode(
        "$SONG$place|${request.videoId}", request.title, request.artist, playable = true,
        coverUrl = request.coverUrl, action = offered(action(request.videoId))
    )

    private fun list(value: CollectionResult, kind: String): CarNode {
        val page = synchronized(pages) { pages[value.playlistId] }
        val action = offered(page?.let(::action)
            ?: if (queue.collections().any { it.collectionId == value.playlistId }) CarAction.DOWNLOADING else CarAction.DOWNLOAD)
        val subtitle = listOf(kind, value.artistName).filter { it.isNotEmpty() }.joinToString(" • ")
        return CarNode(LIST + value.playlistId, value.name, subtitle, browsable = true,
            coverUrl = cover(value.thumbnails), action = action)
    }

    /** No download button without a plugin that downloads. */
    private fun offered(action: CarAction) =
        action.takeIf { it == CarAction.DOWNLOADED || catalog.hasAudio() }

    private fun action(videoId: String): CarAction {
        if (videoId in library.current().byVideo) return CarAction.DOWNLOADED
        return when (queue.job(videoId)?.state) {
            JobState.DONE -> CarAction.DOWNLOADED
            JobState.QUEUED, JobState.RUNNING -> CarAction.DOWNLOADING
            else -> CarAction.DOWNLOAD
        }
    }

    private fun action(page: CollectionPage): CarAction {
        val states = page.tracks.map { action(it.videoId) }
        return when {
            states.isNotEmpty() && states.all { it == CarAction.DOWNLOADED } -> CarAction.DOWNLOADED
            queue.collections().any { it.collectionId == page.playlistId } &&
                states.any { it == CarAction.DOWNLOADING } -> CarAction.DOWNLOADING
            else -> CarAction.DOWNLOAD
        }
    }

    private fun listIdOf(id: String): String? =
        if (id.startsWith(LIST)) Validation.playlistId(id.removePrefix(LIST)) else null

    /** "net|<album or playlist, or nothing>|<video>". */
    private fun split(id: String): Pair<String, String>? {
        if (!id.startsWith(SONG)) return null
        val parts = id.removePrefix(SONG).split('|')
        if (parts.size != 2) return null
        val place = if (parts[0].isEmpty()) "" else Validation.playlistId(parts[0])
        return place to Validation.videoId(parts[1])
    }

    companion object {
        private const val SONG = "net|"
        private const val LIST = "netlist|"
        private const val ALL = "netall|"

        fun owns(id: String) = id.startsWith(SONG) || id.startsWith(LIST) || id.startsWith(ALL)
    }
}
