package com.openfy.player.online

import java.net.MalformedURLException
import java.net.URL
import java.text.Normalizer

/** A playlist often holds video clips, whose picture is a frame of the video. These find the song's album cover. */
object SongCover {
    private const val NOISE =
        "official|oficial|video|vídeo|audio|áudio|lyrics|lyric|letra|legendado|clipe|clip|visualizer|visualiser|hd|hq|4k|mv|m/v"
    // Words of another recording: a part that has one of them stays.
    private const val KEEP =
        "(?<![\\p{L}\\p{N}])(?:live|ao vivo|remix|cover|version|acoustic|acústico|slowed|sped|speed|instrumental|karaoke)(?![\\p{L}\\p{N}])"
    private const val OPEN = "[(\\[](?![^()\\[\\]]*$KEEP)"
    private const val FEAT_WORD = "(?:feat|ft)(?:\\.\\s*|\\s+)"
    private val BRACKET_NOISE = Regex(
        "$OPEN[^()\\[\\]]*(?<![\\p{L}\\p{N}])(?:$NOISE)(?![\\p{L}\\p{N}])[^()\\[\\]]*[)\\]]",
        RegexOption.IGNORE_CASE
    )
    private val BRACKET_FEAT = Regex("$OPEN\\s*$FEAT_WORD[^()\\[\\]]*[)\\]]", RegexOption.IGNORE_CASE)
    // Stops at the "A - B" separator, so that the song is not lost with the guest, and at a bracket.
    private val FEAT = Regex(
        "(?<![\\p{L}\\p{N}])$FEAT_WORD(?:(?!$KEEP).)*?(?=\\s[-–—]\\s|\\s*[(\\[]|$)",
        RegexOption.IGNORE_CASE
    )
    private val ARTISTS =
        Regex("\\s*[,&]\\s*|\\s+(?:e|and|x)\\s+|\\s+(?:feat|ft)(?:\\.\\s*|\\s+)", RegexOption.IGNORE_CASE)
    private val SEPARATOR = Regex("\\s[-–—]\\s")
    private val ARTIST_SUFFIX = Regex("(?:\\s*-\\s*Topic|\\s*VEVO|\\s*Official)+$", RegexOption.IGNORE_CASE)
    private val SPACES = Regex("\\s+")
    private val NOT_WORD = Regex("[^\\p{L}\\p{N}]+")
    private val SIZE = Regex("=w[0-9]+-h[0-9]+")

    private class Title(val whole: String, val a: String, val b: String)

    fun isVideoImage(url: String): Boolean {
        val host = try {
            URL(url).host.lowercase()
        } catch (error: MalformedURLException) {
            return false
        }
        return host == "ytimg.com" || host.endsWith(".ytimg.com")
    }

    fun clean(text: String): String = text
        .replace(BRACKET_NOISE, " ")
        .replace(BRACKET_FEAT, " ")
        .replace(FEAT, " ")
        .replace(SPACES, " ")
        .trim()

    private fun norm(text: String) =
        Normalizer.normalize(text, Normalizer.Form.NFD).lowercase().replace(NOT_WORD, "")

    private fun stripArtist(artist: String) = artist.trim().replace(ARTIST_SUFFIX, "").trim()

    private fun split(title: String): Title {
        val cleaned = clean(title)
        val separator = SEPARATOR.find(cleaned) ?: return Title(cleaned, "", "")
        return Title(cleaned, cleaned.substring(0, separator.range.first), cleaned.substring(separator.range.last + 1))
    }

    fun query(title: String, artist: String): String {
        val parts = split(title)
        return (if (parts.b.isEmpty()) "${parts.whole} ${stripArtist(artist)}" else "${parts.a} ${parts.b}").trim()
    }

    private fun artistNames(artist: String) =
        (listOf(artist) + artist.split(ARTISTS)).map(::norm).filter { it.isNotEmpty() }

    // The whole name or one of its parts; "contains" would take a tribute band for the artist.
    private fun sameArtist(x: String, y: String) = artistNames(y).let { names -> artistNames(x).any { it in names } }

    /** The large cover of the first result that is surely the same song, or null. */
    fun find(title: String, artist: String, results: List<SongResult>): String? {
        val parts = split(title)
        val asked = stripArtist(artist)
        for (result in results) {
            val name = norm(clean(result.name))
            val url = result.thumbnails.lastOrNull()?.url ?: continue
            if (name.isEmpty() || isVideoImage(url)) continue
            val by = result.artistName
            val same = (name == norm(parts.whole) && sameArtist(by, asked)) ||
                (name == norm(parts.b) && (sameArtist(by, asked) || sameArtist(by, parts.a)))
            if (!same) continue
            val large = url.replace(SIZE, "=w544-h544")
            if (Validation.isImageUrl(large)) return large
        }
        return null
    }
}
