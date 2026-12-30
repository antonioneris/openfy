package com.openfy.player.online

import android.util.Log
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/** What was playing, to go on after the app was closed. */
class SavedPlayback(
    val items: List<QueueItem>,
    val index: Int,
    val position: Long,
    val shuffle: Boolean,
    val repeat: String,
    /** The order before shuffling, as item ids. */
    val original: List<String>
)

/** The queue once and then one short line for every new position. */
class SavedQueue(private val file: File) {
    private val disk = QueueFile(file)

    @Synchronized
    fun save(value: SavedPlayback) {
        if (value.items.isEmpty()) return clear()
        disk.rewrite(place(value).put("original", JSONArray(value.original))
            .put("items", JSONArray(value.items.map { it.json().put("online", it.online) })))
    }

    @Synchronized
    fun move(value: SavedPlayback) {
        if (!disk.canAppend() || disk.appended >= 200) save(value) else disk.append(place(value))
    }

    private fun place(value: SavedPlayback) = JSONObject().put("index", value.index)
        .put("position", value.position / 1000.0).put("shuffle", value.shuffle).put("repeat", value.repeat)

    @Synchronized
    fun clear() {
        file.delete()
    }

    @Synchronized
    fun load(): SavedPlayback? = try {
        val lines = disk.read().transactions
        lines.firstOrNull()?.let { first ->
            val rows = first.getJSONArray("items")
            val items = Validation.items(first).mapIndexed { i, item ->
                item.copy(online = item.videoId != null && rows.getJSONObject(i).optBoolean("online"))
            }
            val last = lines.last()
            val order = first.optJSONArray("original") ?: JSONArray()
            SavedPlayback(items, Validation.index(last, items.size), Validation.position(last),
                last.optBoolean("shuffle"), last.optString("repeat", "none"), List(order.length()) { order.getString(it) })
        }?.takeIf { it.items.isNotEmpty() }
    } catch (error: Exception) {
        Log.w("OpenFy", "Unreadable saved queue", error)
        disk.setAside()
        null
    }

    companion object {
        const val FILE = "playback.json"
    }
}
