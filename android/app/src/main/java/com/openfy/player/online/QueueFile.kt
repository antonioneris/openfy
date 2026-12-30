package com.openfy.player.online

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import org.json.JSONArray
import org.json.JSONObject

/**
 * The queue on disk: one JSON transaction per line, appended and synced, so that a
 * change costs the size of the change and not of the whole queue. A line cut short
 * by a kill is dropped. Now and then [rewrite] replaces everything atomically by a
 * single line. A file holding a JSON array is the format of the first versions.
 */
class QueueFile(private val file: File) {
    class Loaded(val transactions: List<JSONObject>, val legacy: JSONArray?, val needsRewrite: Boolean)

    /** Lines written since the last rewrite. */
    var appended = 0
        private set

    /** True when the end of the file cannot be trusted for appending. */
    private var broken = false

    fun read(): Loaded {
        val text = if (file.isFile) file.readText() else ""
        if (text.isEmpty()) return Loaded(emptyList(), null, false)
        if (text.startsWith("[")) return Loaded(emptyList(), JSONArray(text), true)
        val parts = text.split('\n')
        val transactions = mutableListOf<JSONObject>()
        // The piece after the last newline is empty, or a write that never finished.
        var torn = parts.last().isNotEmpty()
        for (line in parts.dropLast(1)) {
            val value = try {
                JSONObject(line)
            } catch (error: Exception) {
                torn = true
                break
            }
            transactions.add(value)
        }
        if (transactions.isEmpty()) throw IOException("unreadable queue")
        appended = transactions.size - 1
        return Loaded(transactions, null, torn)
    }

    /** Keeps an unreadable file for inspection. */
    fun setAside() {
        file.renameTo(File(file.path + ".bad"))
    }

    fun canAppend(): Boolean = !broken && file.isFile

    /** Returns once the line is on disk; throws if it is not. */
    fun append(transaction: JSONObject) {
        try {
            write(file, transaction, append = true)
            appended++
        } catch (error: Exception) {
            broken = true
            throw error
        }
    }

    fun rewrite(transaction: JSONObject) {
        val temporary = File(file.path + ".tmp")
        try {
            file.parentFile?.mkdirs()
            write(temporary, transaction, append = false)
            if (!temporary.renameTo(file)) throw IOException("rename failed")
            appended = 0
            broken = false
        } finally {
            temporary.delete()
        }
    }

    private fun write(target: File, transaction: JSONObject, append: Boolean) {
        FileOutputStream(target, append).use {
            it.write((transaction.toString() + "\n").toByteArray(Charsets.UTF_8))
            it.fd.sync()
        }
    }
}
