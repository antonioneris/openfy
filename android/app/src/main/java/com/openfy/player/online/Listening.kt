package com.openfy.player.online

import java.io.File
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

class ListeningFile(file: File) {
    private val disk = QueueFile(file)
    private val entries = linkedMapOf<String, JSONObject>()

    init {
        val log = disk.read()
        for (transaction in log.transactions) apply(transaction)
        if (log.needsRewrite) compact()
    }

    private fun apply(transaction: JSONObject) {
        transaction.optJSONArray("entries")?.let { rows ->
            for (index in 0 until rows.length()) {
                val row = rows.getJSONObject(index)
                entries[row.getString("entryId")] = row
            }
        }
        transaction.optJSONArray("removed")?.let { removed ->
            for (index in 0 until removed.length()) entries.remove(removed.getString(index))
        }
    }

    private fun compact() {
        disk.rewrite(JSONObject().put("entries", JSONArray(entries.values)))
    }

    private fun commit(transaction: JSONObject) {
        if (disk.canAppend()) {
            disk.append(transaction)
        } else {
            val snapshot = JSONObject().put("entries", JSONArray(entries.values))
            val rows = transaction.optJSONArray("entries")
            if (rows != null) snapshot.getJSONArray("entries").put(rows.getJSONObject(0))
            transaction.optJSONArray("removed")?.let { snapshot.put("removed", it) }
            disk.rewrite(snapshot)
        }
        apply(transaction)
        if (disk.appended >= 100) {
            try {
                compact()
            } catch (_: java.io.IOException) {
                // The transaction is already durable.
            }
        }
    }

    @Synchronized
    fun record(track: String, millis: Long, play: Boolean, at: Long) {
        val row = JSONObject().put("entryId", UUID.randomUUID().toString()).put("trackId", track)
            .put("seconds", millis / 1000.0).put("plays", if (play) 1 else 0).put("at", at)
        commit(JSONObject().put("entries", JSONArray().put(row)))
    }

    @Synchronized
    fun list(): JSONArray = JSONArray(entries.values)

    @Synchronized
    fun acknowledge(ids: List<String>) {
        val removed = ids.filter { it in entries }
        if (removed.isNotEmpty()) commit(JSONObject().put("removed", JSONArray(removed)))
    }
}

class Listening(private val record: (String, Long, Boolean, Long) -> Unit) {
    private var track: String? = null
    private var last: Long? = null
    private var total = 0L
    private var saved = 0L

    fun update(now: Long, at: Long, playing: Boolean, next: String?, restart: Boolean = false) {
        last?.let { total += (now - it).coerceAtLeast(0) }
        val changed = restart || track != next
        val play = total >= 10_000 && saved < 10_000
        val pending = total - saved
        if (track != null && pending > 0 && (play || pending >= 30_000 || changed || !playing)) {
            record(checkNotNull(track), pending, play, at)
            saved = total
        }
        if (changed) {
            track = next
            total = 0
            saved = 0
        }
        last = if (playing && track != null) now else null
    }
}
