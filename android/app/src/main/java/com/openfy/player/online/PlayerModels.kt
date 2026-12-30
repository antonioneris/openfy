package com.openfy.player.online

import org.json.JSONObject

data class QueueItem(
    val itemId: String,
    val trackId: String,
    val audioFile: String,
    val title: String,
    val artist: String,
    val album: String,
    val duration: Double,
    val videoId: String? = null,
    /** Loaded by its video id, downloading it first; stays so once the file is known. */
    val online: Boolean = false
) {
    fun json(): JSONObject = JSONObject().put("itemId", itemId).put("trackId", trackId)
        .put("audioFile", audioFile).put("title", title).put("artist", artist)
        .put("album", album).put("duration", duration)
        .apply { videoId?.let { put("videoId", it) } }
}

data class PlayerOptions(
    val volume: Float? = null,
    val repeat: String? = null,
    val shuffle: Boolean? = null,
    val equalizer: List<Double>? = null,
    val changeSleep: Boolean = false,
    val sleep: Any? = null,
    val guitar: Boolean? = null,
    /** Semitones. */
    val pitch: Int? = null
)
