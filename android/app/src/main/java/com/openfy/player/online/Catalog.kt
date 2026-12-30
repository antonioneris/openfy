package com.openfy.player.online

import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Future

/** Search, artist, album and playlist pages. All methods block and must run off the main thread. */
class Catalog(private val source: OnlineSource, private val executor: ExecutorService) {

    /** The four sections in parallel. Fails only if all of them do. */
    fun search(query: String?): SearchResults {
        val valid = Validation.query(query)
        val songs = submit { source.searchSongs(valid) }
        val artists = submit { source.searchArtists(valid) }
        val albums = submit { source.searchAlbums(valid) }
        val playlists = submit { source.searchPlaylists(valid) }

        val failed = mutableListOf<String>()
        val errors = mutableListOf<OnlineException>()
        fun <T> section(name: String, future: Future<List<T>>): List<T> = try {
            await(future)
        } catch (error: OnlineException) {
            failed.add(name)
            errors.add(error)
            emptyList()
        }
        val results = SearchResults(
            section("songs", songs),
            section("artists", artists),
            section("albums", albums),
            section("playlists", playlists),
            failed
        )
        if (errors.size == 4) throw errors.first()
        return results
    }

    /**
     * The extractor only reads the name and picture of an artist's channel, so the
     * songs and albums are the searches for that name that belong to this artist.
     */
    fun artist(artistId: String?): ArtistPage {
        val id = Validation.artistId(artistId)
        val header = try {
            source.artistHeader(id)
        } catch (error: Exception) {
            throw Errors.map(error)
        }
        val songs = submit { source.searchSongs(header.name) }
        val albums = submit { source.searchAlbums(header.name) }
        val songResults = runCatching { await(songs) }
        val albumResults = runCatching { await(albums) }
        if (songResults.isFailure && albumResults.isFailure) throw songResults.exceptionOrNull()!!
        return ArtistPage(
            id,
            header.name,
            header.thumbnails,
            songResults.getOrDefault(emptyList()).filter { it.artistId == id },
            albumResults.getOrDefault(emptyList()).filter { it.artistId == id }
        )
    }

    fun collection(playlistId: String?, isCancelled: () -> Boolean = { false }): CollectionPage {
        val id = Validation.playlistId(playlistId)
        return try {
            source.collection(id, Validation.MAX_ITEMS, isCancelled)
        } catch (error: Exception) {
            throw Errors.map(error)
        }
    }

    private fun <T> submit(block: () -> T): Future<T> = executor.submit(Callable { block() })

    private fun <T> await(future: Future<T>): T = try {
        future.get()
    } catch (error: ExecutionException) {
        throw Errors.map(error.cause ?: error)
    } catch (error: InterruptedException) {
        throw Errors.map(error)
    }
}
