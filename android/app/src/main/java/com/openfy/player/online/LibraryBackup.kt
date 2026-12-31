package com.openfy.player.online

import org.json.JSONArray
import org.json.JSONObject

object LibraryBackup {
    const val MAX_BYTES = 8 * 1024 * 1024
    private const val MAX_TRACKS = 20000
    private val hash = Regex("[a-f0-9]{64}")

    private fun invalid(): Nothing = throw OnlineException(ErrorCode.INVALID_INPUT, ErrorData("backup"))

    private fun text(row: JSONObject, key: String, limit: Int = 1000): String {
        val value = row.opt(key) as? String ?: invalid()
        if (value.length > limit || value.contains('\u0000')) invalid()
        return value
    }

    private fun number(row: JSONObject, key: String, max: Double): Double {
        val value = (row.opt(key) as? Number)?.toDouble() ?: invalid()
        if (value !in 0.0..max) invalid()
        return value
    }

    private fun array(row: JSONObject, key: String, limit: Int): JSONArray {
        val values = row.optJSONArray(key) ?: invalid()
        if (values.length() > limit) invalid()
        return values
    }

    private fun id(row: JSONObject): String {
        val value = text(row, "id", 4096)
        if (value.isBlank() || value.any { it.isISOControl() } ||
            value in setOf("__proto__", "prototype", "constructor")) invalid()
        return value
    }

    /** The songs of the online list. They only say what is missing, so a bad one is left out. */
    private fun sources(rows: JSONArray?): JSONArray {
        val kept = JSONArray()
        for (i in 0 until minOf(rows?.length() ?: 0, Validation.MAX_ITEMS)) {
            try {
                val row = rows?.optJSONObject(i) ?: continue
                val cover = row.opt("coverUrl") as? String ?: ""
                val clean = JSONObject().put("id", Validation.videoId(row.opt("id") as? String))
                    .put("name", text(row, "name")).put("artist", text(row, "artist"))
                    .put("duration", if (row.isNull("duration")) JSONObject.NULL else Validation.number(row, "duration", 86_400.0))
                    .put("coverUrl", if (Validation.isImageUrl(cover)) cover else "")
                if (row.has("album")) clean.put("album", text(row, "album"))
                kept.put(clean)
            } catch (_: OnlineException) {
            }
        }
        return kept
    }

    fun validate(input: JSONObject, fromDisk: Boolean): JSONObject {
        if (input.opt("version") != 1) invalid()
        val tracks = array(input, "tracks", MAX_TRACKS)
        val playlists = array(input, "playlists", Validation.MAX_ITEMS)
        val cleanTracks = JSONArray()
        val ids = hashSetOf<String>()
        val files = hashSetOf<String>()
        for (i in 0 until tracks.length()) {
            val row = tracks.optJSONObject(i) ?: invalid()
            val id = id(row)
            if (!ids.add(id)) invalid()
            val clean = JSONObject().put("id", id)
                .put("favorite", row.opt("favorite") as? Boolean ?: invalid())
                .put("playCount", number(row, "playCount", Int.MAX_VALUE.toDouble()).toInt())
                .put("lastPlayed", number(row, "lastPlayed", 9e15).toLong())
            if (row.has("audioFile")) {
                val file = Validation.audioFile(row.opt("audioFile") as? String)
                val video = Validation.videoId(row.opt("videoId") as? String)
                if (!files.add(file) || file.substringBefore('.') != video) invalid()
                clean.put("audioFile", file).put("videoId", video)
                    .put("title", text(row, "title")).put("artist", text(row, "artist"))
                    .put("album", text(row, "album")).put("duration", number(row, "duration", 86400.0))
                if (row.has("albumArtist")) clean.put("albumArtist", text(row, "albumArtist"))
                if (row.has("lyrics")) clean.put("lyrics", text(row, "lyrics", 16000))
                if (fromDisk) {
                    val path = text(row, "path", 4096)
                    if (!MusicNames.relative(path) || path.count { it == '/' } != 2) invalid()
                    val checksum = text(row, "checksum")
                    val size = number(row, "size", 9e15).toLong()
                    if (!hash.matches(checksum) || size <= 0) invalid()
                    clean.put("path", path).put("size", size).put("checksum", checksum)
                }
            } else {
                val path = text(row, "path", 4096)
                if (!MusicNames.relative(path)) invalid()
                clean.put("path", path)
            }
            cleanTracks.put(clean)
        }
        val cleanLists = JSONArray()
        val listIds = hashSetOf<String>()
        for (i in 0 until playlists.length()) {
            val row = playlists.optJSONObject(i) ?: invalid()
            val id = id(row)
            if (!listIds.add(id)) invalid()
            val members = array(row, "trackIds", MAX_TRACKS)
            val clean = JSONObject().put("id", id).put("name", text(row, "name"))
            val kept = JSONArray()
            for (j in 0 until members.length()) {
                val member = members.opt(j) as? String ?: invalid()
                if (member in ids) kept.put(member)
            }
            clean.put("trackIds", kept)
            if (row.has("ytPlaylistId")) {
                clean.put("ytPlaylistId", Validation.playlistId(row.opt("ytPlaylistId") as? String))
            }
            if (row.has("sourceTracks")) clean.put("sourceTracks", sources(row.optJSONArray("sourceTracks")))
            cleanLists.put(clean)
        }
        return JSONObject().put("version", 1).put("tracks", cleanTracks).put("playlists", cleanLists)
    }
}
