package com.openfy.player.online

import org.json.JSONArray
import org.json.JSONObject

/** The content of the internet, from the plugin that is on. Answers arrive already cleaned. */
class PluginSource(private val plugins: PluginStore, private val engine: PluginEngine) : OnlineSource {

    override fun hasAudio(): Boolean = plugins.active("audio") != null

    private fun call(kind: String, args: JSONObject, isCancelled: () -> Boolean = { false }): JSONObject {
        val plugin = plugins.active(kind) ?: throw OnlineException(ErrorCode.NO_PLUGIN)
        return engine.call(plugin, kind, args, isCancelled)
    }

    override fun search(query: String): SearchResults {
        val value = call("search", JSONObject().put("query", query))
        val failed = value.getJSONArray("failed")
        return SearchResults(
            value.list("songs", ::song),
            value.list("artists", ::artistResult),
            value.list("albums", ::listing),
            value.list("playlists", ::listing),
            List(failed.length()) { failed.getString(it) }
        )
    }

    override fun suggest(query: String): Suggestions {
        val value = call("suggest", JSONObject().put("query", query))
        val words = value.getJSONArray("suggestions")
        return Suggestions(List(words.length()) { words.getString(it) }, value.list("artists", ::artistResult))
    }

    override fun artist(artistId: String): ArtistPage {
        val value = call("artist", JSONObject().put("id", artistId))
        return ArtistPage(
            value.getString("artistId"), value.getString("name"), thumbnails(value),
            value.list("songs", ::song), value.list("albums", ::listing)
        )
    }

    override fun collection(playlistId: String, isCancelled: () -> Boolean): CollectionPage {
        val value = call("collection", JSONObject().put("id", playlistId), isCancelled)
        val artist = value.getJSONObject("artist")
        return CollectionPage(
            type = value.getString("type"),
            playlistId = value.getString("playlistId"),
            name = value.getString("name"),
            artistId = artist.textOrNull("artistId"),
            artistName = artist.getString("name"),
            thumbnails = thumbnails(value),
            tracks = value.list("tracks", ::song),
            skipped = value.getInt("skipped"),
            truncated = value.getBoolean("truncated"),
            year = if (value.isNull("year")) null else value.getInt("year")
        )
    }

    /** { link } as the page reads it. */
    override fun link(url: String): JSONObject = call("link", JSONObject().put("url", url))

    override fun resolveAudio(request: DownloadRequest, isCancelled: () -> Boolean): ResolvedAudio {
        val plugin = plugins.active("audio") ?: throw OnlineException(ErrorCode.NO_PLUGIN)
        val args = JSONObject()
            .put("id", request.videoId)
            .put("title", request.title)
            .put("artist", request.artist)
            .put("album", request.album)
            .put("duration", request.duration ?: JSONObject.NULL)
            .put("formats", JSONArray().put(Container.M4A.extension).put(Container.MP3.extension))
        val value = engine.call(plugin, "audio", args, isCancelled)
        val headers = value.getJSONObject("headers")
        val candidate = AudioCandidate(
            url = value.getString("url"),
            itag = value.getInt("version"),
            container = if (value.getString("format") == Container.MP3.extension) Container.MP3 else Container.M4A,
            contentLength = if (value.isNull("size")) -1L else value.getLong("size"),
            headers = PluginHttp.headers(headers.keys().asSequence().associateWith { headers.opt(it) }),
            hosts = plugin.hosts,
            isCurrent = { engine.isOn(plugin.sha256) }
        )
        return ResolvedAudio(if (value.isNull("duration")) null else value.getLong("duration"), candidate)
    }

    private fun <T> JSONObject.list(name: String, convert: (JSONObject) -> T): List<T> {
        val rows = getJSONArray(name)
        return List(rows.length()) { convert(rows.getJSONObject(it)) }
    }

    private fun JSONObject.textOrNull(name: String): String? = if (isNull(name)) null else getString(name)

    private fun thumbnails(value: JSONObject): List<Thumbnail> =
        value.list("thumbnails") { Thumbnail(it.getString("url"), it.getInt("width"), it.getInt("height")) }

    private fun song(value: JSONObject): SongResult {
        val artist = value.getJSONObject("artist")
        return SongResult(
            videoId = value.getString("videoId"),
            name = value.getString("name"),
            artistId = artist.textOrNull("artistId"),
            artistName = artist.getString("name"),
            duration = if (value.isNull("duration")) null else value.getLong("duration"),
            thumbnails = thumbnails(value),
            albumName = value.optJSONObject("album")?.getString("name").orEmpty()
        )
    }

    private fun artistResult(value: JSONObject) =
        ArtistResult(value.getString("artistId"), value.getString("name"), thumbnails(value))

    private fun listing(value: JSONObject): CollectionResult {
        val artist = value.getJSONObject("artist")
        return CollectionResult(
            value.getString("playlistId"), value.getString("name"),
            artist.textOrNull("artistId"), artist.getString("name"), thumbnails(value)
        )
    }
}
