package com.openfy.player.online

import java.net.URLDecoder
import java.net.URLEncoder
import kotlin.random.Random

enum class CarStyle { LIST, GRID }

enum class CarAction { DOWNLOAD, DOWNLOADING, DOWNLOADED, LIKE, UNLIKE }

/** One entry of the car's screens. */
data class CarNode(
    val id: String,
    val title: String,
    val subtitle: String = "",
    val playable: Boolean = false,
    val browsable: Boolean = false,
    val coverKey: String = "",
    val coverUrl: String = "",
    val group: String? = null,
    /** How the children look. */
    val style: CarStyle = CarStyle.LIST,
    val icon: String? = null,
    val action: CarAction? = null
)

/** Where playing something starts. */
data class CarQueue(val items: List<QueueItem>, val index: Int)

/**
 * The screens of the car, from the library alone. Ids say where a song was picked, so that
 * its list becomes the queue; they come back from outside and are looked up, never trusted.
 */
class CarTree(private val library: CarSnapshot, private val random: Random = Random.Default) {

    fun root(): List<CarNode> = listOf(
        CarNode(HOME, "Início", browsable = true, style = CarStyle.GRID, icon = "car_home"),
        CarNode(PLAYLISTS, "Playlists", browsable = true, icon = "car_playlist"),
        CarNode(ALBUMS, "Álbuns", browsable = true, style = CarStyle.GRID, icon = "car_album"),
        CarNode(ARTISTS, "Artistas", browsable = true, icon = "car_artist")
    )

    /** null when there is no such place. */
    fun children(id: String): List<CarNode>? {
        if (id == ROOT) return root()
        if (id !in TABS) return songs(id)?.map { node(it, id) }
        if (library.tracks.isEmpty()) {
            return listOf(CarNode(EMPTY, "Sua biblioteca está vazia", "Use a busca para baixar músicas"))
        }
        return when (id) {
            HOME -> home()
            PLAYLISTS -> playlists()
            ALBUMS -> albums.entries.sortedBy { plain(it.value.first().album) }.map { album(it.key, it.value) }
            else -> artists.entries.sortedBy { plain(it.value.first().artist) }.map { (key, tracks) ->
                CarNode(part(ARTIST, key), tracks.first().artist, count(tracks.size), browsable = true,
                    coverKey = cover(tracks))
            }
        }
    }

    fun find(id: String): CarNode? {
        if (id == ROOT) return CarNode(ROOT, "OpenFy", browsable = true)
        root().find { it.id == id }?.let { return it }
        val (place, track) = split(id) ?: return children(PLAYLISTS)?.find { it.id == id }
            ?: children(ALBUMS)?.find { it.id == id } ?: children(ARTISTS)?.find { it.id == id }
        return library.byId[track]?.let { node(it, place) }
    }

    /** The queue for something chosen; null when it does not exist (any more). */
    fun queue(id: String): CarQueue? {
        if (id == SHUFFLE) {
            return library.tracks.ifEmpty { null }?.let { CarQueue(it.shuffled(random).map(::item), 0) }
        }
        val (place, track) = split(id) ?: return songs(id)?.ifEmpty { null }?.let { CarQueue(it.map(::item), 0) }
        // A search result plays alone: what follows is up to autoplay.
        if (place.startsWith(FOUND)) return library.byId[track]?.let { CarQueue(listOf(item(it)), 0) }
        val list = songs(place) ?: return null
        val index = list.indexOfFirst { it.trackId == track }
        return if (index < 0) null else CarQueue(list.map(::item), index)
    }

    fun trackOf(id: String): CarTrack? = split(id)?.let { library.byId[it.second] }

    /** Songs, albums, artists and playlists for a search, the best first. */
    fun search(query: String): List<CarNode> {
        val words = plain(query).split(' ').filter { it.isNotEmpty() }
        if (words.isEmpty()) return emptyList()
        val group = "Na sua biblioteca"
        fun matches(text: String) = words.all { it in text }
        val lists = playlists().filter { it.browsable && matches(plain(it.title)) }
        val records = albums.entries.filter { matches(plain(it.value.first().album)) }.map { album(it.key, it.value) }
        val people = artists.entries.filter { matches(plain(it.value.first().artist)) }.map { (key, tracks) ->
            CarNode(part(ARTIST, key), tracks.first().artist, "Artista", browsable = true, coverKey = cover(tracks))
        }
        return (found(query).take(20).map { node(it, FOUND + part("", query)) } +
            people.take(5) + records.take(5) + lists.take(5)).map { it.copy(group = group) }
    }

    /** The queue for "tocar X": a song by its name, else an artist, album or playlist. */
    fun voice(query: String, artist: String? = null, album: String? = null, title: String? = null): CarQueue? {
        val wanted = plain(query)
        if (wanted.isEmpty()) return queue(SHUFFLE)
        fun play(tracks: List<CarTrack>?) = tracks?.ifEmpty { null }?.let { CarQueue(it.map(::item), 0) }
        val singer = artist?.let(::plain).orEmpty()
        if (!title.isNullOrBlank()) {
            val name = plain(title)
            val hit = library.tracks.filter { plain(it.title) == name && singer in plain(it.artist) }
                .maxByOrNull { it.playCount }
            return hit?.let { play(listOf(it)) }
        }
        if (!album.isNullOrBlank()) {
            return play(named(plain(album), singer))
        }
        if (singer.isNotEmpty()) return play(songs(part(ARTIST, singer)))
        library.playlists.find { plain(it.name) == wanted }?.let { list ->
            play(songs(part(PLAYLIST, list.id)))?.let { return it }
        }
        if (wanted == "musicas curtidas" || wanted == "curtidas") play(songs(LIKED))?.let { return it }
        library.tracks.filter { plain(it.title) == wanted }.maxByOrNull { it.playCount }?.let { return play(listOf(it)) }
        play(songs(part(ARTIST, wanted)))?.let { return it }
        play(named(wanted))?.let { return it }
        return play(found(query).take(1))
    }

    /** What goes on after a queue ends: the same artist, then what is heard the most. */
    fun upNext(current: QueueItem?, recent: Collection<String>): List<QueueItem> {
        val artist = plain(current?.artist.orEmpty())
        return library.tracks.asSequence()
            .filter { it.trackId != current?.trackId && it.trackId !in recent }
            .sortedWith(compareByDescending<CarTrack> { artist.isNotEmpty() && plain(it.artist) == artist }
                .thenByDescending { it.favorite }.thenByDescending { it.playCount })
            .take(10).map(::item).toList()
    }

    /** Same rule as groupAlbums in albums.ts: a download never joins another artist's album of the same name. */
    private fun owner(track: CarTrack, local: Map<String, String>) = when {
        track.albumArtist.isNotBlank() -> plain(track.albumArtist)
        track.videoId != null -> plain(track.artist)
        else -> local[plain(track.album)].orEmpty()
    }

    /** The biggest album of that name, of this singer when one is given. */
    private fun named(name: String, singer: String = ""): List<CarTrack>? =
        albums.filterKeys { it.substringBefore('|') == name }.values
            .filter { tracks -> singer.isEmpty() || tracks.any { singer in plain(it.artist) || singer in plain(it.albumArtist) } }
            .maxByOrNull { it.size }

    private val albums: Map<String, List<CarTrack>> by lazy {
        val local = library.tracks.filter { it.albumArtist.isBlank() && it.videoId == null }
            .groupBy({ plain(it.album) }, { plain(it.artist) })
            .mapValues { (_, singers) -> singers.distinct().singleOrNull().orEmpty() }
        library.tracks.filter { it.album.isNotBlank() }.groupBy { plain(it.album) + "|" + owner(it, local) }
            .mapValues { (_, tracks) -> tracks.sortedWith(compareBy({ it.trackNumber }, { plain(it.title) })) }
    }

    private val artists: Map<String, List<CarTrack>> by lazy {
        library.tracks.filter { it.artist.isNotBlank() }.groupBy { plain(it.artist) }
            .mapValues { (_, tracks) -> tracks.sortedWith(compareByDescending<CarTrack> { it.playCount }.thenBy { plain(it.title) }) }
    }

    private fun home(): List<CarNode> {
        val shuffle = CarNode(SHUFFLE, "Tocar tudo no aleatório", count(library.tracks.size), playable = true, icon = "car_shuffle")
        return listOf(shuffle) +
            songs(RECENT)!!.map { node(it, RECENT).copy(group = "Ouvidas recentemente") } +
            songs(TOP)!!.map { node(it, TOP).copy(group = "Mais ouvidas") }
    }

    private fun playlists(): List<CarNode> {
        fun list(id: String, name: String, icon: String? = null): CarNode {
            val tracks = songs(id).orEmpty()
            return CarNode(id, name, count(tracks.size), browsable = true, icon = icon,
                coverKey = if (icon == null) cover(tracks) else "")
        }
        return listOf(list(LIKED, "Músicas curtidas", "car_heart"), list(DOWNLOADS, "Baixadas", "car_download")) +
            library.playlists.sortedBy { plain(it.name) }.map { list(part(PLAYLIST, it.id), it.name) }
    }

    private fun songs(id: String): List<CarTrack>? = when (id) {
        LIKED -> library.tracks.filter { it.favorite }.sortedBy { plain(it.title) }
        DOWNLOADS -> library.tracks.filter { it.videoId != null }.sortedBy { plain(it.title) }
        RECENT -> library.tracks.filter { it.lastPlayed > 0 }.sortedByDescending { it.lastPlayed }.take(20)
        TOP -> library.tracks.filter { it.playCount > 0 }.sortedByDescending { it.playCount }.take(20)
        else -> when {
            id.startsWith(PLAYLIST) -> library.playlists.find { it.id == value(id, PLAYLIST) }
                ?.trackIds?.mapNotNull { library.byId[it] }
            id.startsWith(ALBUM) -> albums[value(id, ALBUM)]
            id.startsWith(ARTIST) -> artists[value(id, ARTIST)]
            else -> null
        }
    }

    private fun found(query: String): List<CarTrack> {
        val wanted = plain(query)
        val words = wanted.split(' ').filter { it.isNotEmpty() }
        if (words.isEmpty()) return emptyList()
        return library.tracks.filter { track -> words.all { it in track.searchText } }
            .sortedWith(compareByDescending<CarTrack> { plain(it.title) == wanted }
                .thenByDescending { plain(it.title).startsWith(wanted) }
                .thenByDescending { it.playCount })
    }

    private fun album(key: String, tracks: List<CarTrack>): CarNode {
        val names = tracks.map { it.artist }.distinctBy(::plain)
        return CarNode(part(ALBUM, key), tracks.first().album, tracks.first().albumArtist.ifBlank { null } ?: names.singleOrNull() ?: "Vários artistas",
            browsable = true, coverKey = cover(tracks))
    }

    private fun cover(tracks: List<CarTrack>) = tracks.firstOrNull { it.coverKey.isNotEmpty() }?.coverKey.orEmpty()

    private fun count(size: Int) = if (size == 1) "1 música" else "$size músicas"

    private fun node(track: CarTrack, place: String) = CarNode(
        TRACK + place + "|" + encode(track.trackId), track.title, track.artist, playable = true,
        coverKey = track.coverKey, coverUrl = track.coverUrl,
        action = if (track.favorite) CarAction.UNLIKE else CarAction.LIKE
    )

    /** "track|<place>|<song>" as place and song. */
    private fun split(id: String): Pair<String, String>? {
        if (!id.startsWith(TRACK)) return null
        val parts = id.removePrefix(TRACK).split('|')
        return if (parts.size == 2) parts[0] to (decode(parts[1]) ?: return null) else null
    }

    companion object {
        const val ROOT = "root"
        const val HOME = "home"
        const val PLAYLISTS = "playlists"
        const val ALBUMS = "albums"
        const val ARTISTS = "artists"
        const val SHUFFLE = "shuffle"
        const val EMPTY = "empty"
        const val LIKED = "liked"
        const val DOWNLOADS = "downloads"
        const val RECENT = "recent"
        const val TOP = "top"
        private const val PLAYLIST = "playlist:"
        private const val ALBUM = "album:"
        private const val ARTIST = "artist:"
        private const val FOUND = "found:"
        private const val TRACK = "track|"
        private val TABS = setOf(HOME, PLAYLISTS, ALBUMS, ARTISTS)

        fun encode(text: String): String = URLEncoder.encode(text, "UTF-8")

        fun decode(text: String): String? = try {
            URLDecoder.decode(text, "UTF-8")
        } catch (_: IllegalArgumentException) {
            null
        }

        private fun part(kind: String, value: String) = kind + encode(value)
        private fun value(id: String, kind: String) = decode(id.removePrefix(kind))

        fun item(track: CarTrack) = QueueItem(
            java.util.UUID.randomUUID().toString(), track.trackId, track.audioFile,
            track.title, track.artist, track.album, track.duration, track.videoId
        )
    }
}
