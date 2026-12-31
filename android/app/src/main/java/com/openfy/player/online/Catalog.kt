package com.openfy.player.online

import org.json.JSONObject

/** Checks what the page or the car asks and maps failures. All methods block. */
class Catalog(private val source: OnlineSource) {

    fun search(query: String?): SearchResults {
        val valid = Validation.query(query)
        return guard { source.search(valid) }
    }

    fun suggest(query: String?): Suggestions {
        val valid = Validation.query(query)
        return guard { source.suggest(valid) }
    }

    fun artist(artistId: String?): ArtistPage {
        val id = Validation.artistId(artistId)
        return guard { source.artist(id) }
    }

    fun collection(playlistId: String?, isCancelled: () -> Boolean = { false }): CollectionPage {
        val id = Validation.playlistId(playlistId)
        return guard { source.collection(id, isCancelled) }
    }

    fun link(url: String?): JSONObject {
        val valid = Validation.link(url)
        return guard { source.link(valid) }
    }

    fun hasAudio(): Boolean = source.hasAudio()

    private fun <T> guard(block: () -> T): T = try {
        block()
    } catch (error: Exception) {
        throw Errors.map(error)
    }
}
