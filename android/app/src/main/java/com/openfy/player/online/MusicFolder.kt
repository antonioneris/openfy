package com.openfy.player.online

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.util.AtomicFile
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import org.json.JSONArray
import org.json.JSONObject

private const val GRANTS = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
private const val BACKUP = "openfy-backup.json"
private const val PREVIOUS = "openfy-backup.previous"
private const val TEMP = "openfy-backup.tmp"

private data class Entry(val tree: Uri, val uri: Uri, val path: String, val size: Long, val checksum: String)

class MusicFolder(context: Context) {
    private val resolver = context.contentResolver
    private val preferences = context.getSharedPreferences("openfy-online", Context.MODE_PRIVATE)
    private val index = AtomicFile(File(context.noBackupFilesDir, "music-index.json"))
    private val documents = FolderAccess(resolver, File(context.cacheDir, "import"))
    private val entries = loadIndex()
    @Volatile private var snapshot = entries.toMap()
    private val privateReads = mutableSetOf<String>()
    private var tree = preferences.getString("musicTree", null)?.let { Uri.parse(it) }
    private var revision: String? = null
    private var restored = false

    private fun loadIndex(): MutableMap<String, Entry> {
        val result = mutableMapOf<String, Entry>()
        try {
            val json = JSONObject(index.readFully().toString(Charsets.UTF_8))
            for (key in json.keys()) {
                val item = json.getJSONObject(key)
                result[Validation.audioFile(key)] = Entry(
                    Uri.parse(item.getString("tree")), Uri.parse(item.getString("uri")),
                    item.getString("path"), item.getLong("size"), item.getString("checksum")
                )
            }
        } catch (_: Exception) {
            // Missing or damaged: picking the folder again rebuilds it from the backup.
        }
        return result
    }

    private fun saveIndex() {
        val json = JSONObject()
        for ((key, entry) in entries) {
            json.put(key, JSONObject().put("tree", entry.tree.toString()).put("uri", entry.uri.toString())
                .put("path", entry.path).put("size", entry.size).put("checksum", entry.checksum))
        }
        val bytes = json.toString().toByteArray()
        val stream = index.startWrite()
        try {
            stream.write(bytes)
            stream.fd.sync()
            index.finishWrite(stream)
        } catch (error: Exception) {
            index.failWrite(stream)
            throw error
        }
        check(index.readFully().contentEquals(bytes))
        snapshot = entries.toMap()
    }

    private fun root(tree: Uri) = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
    private fun child(tree: Uri, id: String) = DocumentsContract.buildDocumentUriUsingTree(tree, id)

    private fun available(tree: Uri): Boolean = try {
        resolver.persistedUriPermissions.any { it.uri == tree && it.isReadPermission && it.isWritePermission } &&
            resolver.query(root(tree), arrayOf(Document.COLUMN_DOCUMENT_ID), null, null, null)
                ?.use { it.moveToFirst() } == true
    } catch (_: Exception) {
        false
    }

    @Synchronized
    fun status(): JSONObject {
        val current = tree ?: return JSONObject().put("folder", JSONObject.NULL)
        return JSONObject().put("folder", JSONObject().put("name", preferences.getString("musicName", "Pasta"))
            .put("available", available(current)))
    }

    private fun releaseUnused(old: Uri) {
        if (old != tree && entries.values.none { it.tree == old }) {
            runCatching { resolver.releasePersistableUriPermission(old, GRANTS) }
        }
    }

    @Synchronized
    fun select(uri: Uri, folders: FolderAccess): Pair<FolderAccess.Picked, JSONObject> {
        resolver.takePersistableUriPermission(uri, GRANTS)
        val old = tree
        val picked = folders.open(uri)
        check(preferences.edit().putString("musicTree", uri.toString()).putString("musicName", picked.name).commit())
        tree = uri
        if (old != null) releaseUnused(old)
        val result = readBackup(uri, picked.files.map { it.second })
        val indexed = entries.values.mapTo(hashSetOf()) { DocumentsContract.getDocumentId(it.uri) to it.uri.authority }
        val visible = picked.files.filterNot { (it.second.documentId to uri.authority) in indexed }
        return FolderAccess.Picked(picked.name, visible) to result
    }

    private fun size(uri: Uri): Long? {
        return resolver.query(uri, arrayOf(Document.COLUMN_SIZE), null, null, null)?.use {
            if (it.moveToFirst() && !it.isNull(0)) it.getLong(0) else null
        }
    }

    private fun nameOf(uri: Uri): String? =
        resolver.query(uri, arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }

    fun uri(name: String): Uri? = snapshot[name]?.uri

    fun find(name: String): Pair<Uri, Long>? {
        val entry = snapshot[name] ?: return null
        return try {
            // Another app may have edited the tags, which changes the size.
            size(entry.uri)?.takeIf { it > 0 }?.let { entry.uri to it }
        } catch (_: Exception) {
            null
        }
    }

    fun pin(name: String) = synchronized(privateReads) {
        privateReads.add(name)
    }

    fun pinCurrent(name: String?) = synchronized(privateReads) {
        privateReads.clear()
        if (name != null) privateReads.add(name)
    }

    @Synchronized
    fun delete(name: String): Long {
        val entry = entries[name] ?: return 0
        val bytes = try { size(entry.uri) } catch (_: Exception) { null }
        if (bytes != null) {
            // A file changed by another app is no longer ours to delete.
            val ours = bytes == entry.size &&
                checksum(checkNotNull(resolver.openInputStream(entry.uri))) == entry.checksum
            if (ours) check(DocumentsContract.deleteDocument(resolver, entry.uri))
        }
        // A file or folder out of reach must not keep the song in the library.
        entries.remove(name)
        try {
            saveIndex()
        } catch (error: Exception) {
            entries[name] = entry
            throw error
        }
        releaseUnused(entry.tree)
        return bytes ?: 0
    }

    private fun children(tree: Uri, parent: Uri) = documents.children(tree, DocumentsContract.getDocumentId(parent))

    private fun directory(tree: Uri, parent: Uri, name: String): Uri {
        val existing = children(tree, parent).firstOrNull { it.isDirectory && it.name == name }
        return if (existing != null) child(tree, existing.documentId)
        else checkNotNull(DocumentsContract.createDocument(resolver, parent, Document.MIME_TYPE_DIR, name))
    }

    private fun checksum(input: InputStream): String {
        val digest = MessageDigest.getInstance("SHA-256")
        input.use {
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val count = it.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    @Synchronized
    fun move(item: MoveItem, source: File, mime: String) {
        val current = tree ?: return
        if (!source.isFile || source.length() == 0L || synchronized(privateReads) { item.audioFile in privateReads }) return
        check(available(current))
        val old = entries[item.audioFile]
        if (old != null && find(item.audioFile) != null) {
            synchronized(privateReads) {
                if (item.audioFile !in privateReads && source.length() == old.size &&
                    checksum(source.inputStream()) == old.checksum) source.delete()
            }
            return
        }
        val artist = MusicNames.clean(item.artist, "Artista desconhecido")
        val album = MusicNames.clean(item.album, "Álbum desconhecido")
        val artistDir = directory(current, root(current), artist)
        val albumDir = directory(current, artistDir, album)
        val names = children(current, albumDir).mapTo(hashSetOf()) { it.name.lowercase() }
        val filename = MusicNames.unique(item.title, item.audioFile.substringAfter('.'), names)
        val uri = checkNotNull(DocumentsContract.createDocument(resolver, albumDir, mime, filename))
        try {
            val bytes = source.length()
            val written = checkNotNull(resolver.openOutputStream(uri, "w")).use { output ->
                source.inputStream().use { it.copyTo(output) }
            }
            check(written == bytes && size(uri) == bytes)
            val digest = checksum(checkNotNull(resolver.openInputStream(uri)))
            // The provider may have changed the name.
            val path = "$artist/$album/${nameOf(uri) ?: filename}"
            entries[item.audioFile] = Entry(current, uri, path, bytes, digest)
            saveIndex()
        } catch (error: Exception) {
            if (old == null) entries.remove(item.audioFile) else entries[item.audioFile] = old
            runCatching { DocumentsContract.deleteDocument(resolver, uri) }
            throw error
        }
        synchronized(privateReads) {
            if (item.audioFile !in privateReads) source.delete()
        }
        if (old != null) releaseUnused(old.tree)
    }

    private fun backupFile(tree: Uri, name: String): Uri? {
        val matches = children(tree, root(tree)).filter { it.name == name }
        check(matches.size <= 1)
        return matches.firstOrNull()?.let { child(tree, it.documentId) }
    }

    private fun read(uri: Uri): ByteArray = checkNotNull(resolver.openInputStream(uri)).use { stream ->
        val bytes = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (true) {
            val count = stream.read(buffer)
            if (count < 0) break
            check(bytes.size() + count <= LibraryBackup.MAX_BYTES)
            bytes.write(buffer, 0, count)
        }
        bytes.toByteArray()
    }

    private fun currentBackup(tree: Uri): ByteArray? {
        val uri = backupFile(tree, BACKUP) ?: backupFile(tree, PREVIOUS) ?: return null
        return read(uri)
    }

    @Synchronized
    fun readBackup(): JSONObject {
        val current = tree ?: return JSONObject().put("backup", JSONObject.NULL).put("revision", "")
        return readBackup(current, null)
    }

    private fun readBackup(tree: Uri, scanned: List<ScannedFile>?): JSONObject {
        restored = false
        return try {
            recover(tree, scanned)
        } catch (_: Exception) {
            JSONObject().put("backupError", true).put("backup", JSONObject.NULL).put("revision", "")
        }
    }

    private fun recover(tree: Uri, scanned: List<ScannedFile>?): JSONObject {
        val bytes = currentBackup(tree)
        revision = bytes?.let { checksum(it.inputStream()) }
        val result = JSONObject().put("revision", revision ?: "").put("backup", JSONObject.NULL)
        if (bytes != null) {
            val backup = LibraryBackup.validate(JSONObject(bytes.toString(Charsets.UTF_8)), true)
            val files = scanned ?: FolderScanner.scan(DocumentsContract.getTreeDocumentId(tree)) {
                documents.children(tree, it)
            }
            restoreIndex(tree, backup, files)
            result.put("backup", backup)
        }
        restored = true
        return result
    }

    private fun restoreIndex(tree: Uri, backup: JSONObject, files: List<ScannedFile>) {
        val byPath = files.groupBy { if (it.folder.isEmpty()) it.name else "${it.folder}/${it.name}" }
        val rows = backup.getJSONArray("tracks")
        val added = mutableMapOf<String, Entry>()
        val used = entries.values.mapTo(hashSetOf()) { it.uri }
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            if (!row.has("audioFile")) continue
            val name = row.getString("audioFile")
            val path = row.getString("path")
            val file = byPath[path]?.singleOrNull()
            val existing = entries[name]
            if (existing != null && find(name) != null) continue
            if (file == null || file.sizeBytes != row.getLong("size")) {
                row.put("missing", true)
                continue
            }
            val uri = child(tree, file.documentId)
            val digest = row.getString("checksum")
            val matches = runCatching { checksum(checkNotNull(resolver.openInputStream(uri))) == digest }
            if (uri in used || matches.getOrNull() != true) {
                row.put("missing", true)
                continue
            }
            used.add(uri)
            added[name] = Entry(tree, uri, path, file.sizeBytes, digest)
        }
        if (added.isNotEmpty()) {
            val before = entries.toMap()
            entries.putAll(added)
            try {
                saveIndex()
            } catch (error: Exception) {
                entries.clear()
                entries.putAll(before)
                throw error
            }
            before.values.map { it.tree }.distinct().forEach { releaseUnused(it) }
        }
    }

    @Synchronized
    fun writeBackup(input: JSONObject, expected: String): String {
        val current = checkNotNull(tree)
        check(restored && expected == revision.orEmpty())
        val previous = currentBackup(current)
        check(previous?.let { checksum(it.inputStream()) } == revision)
        val tracks = input.getJSONArray("tracks")
        val saved = JSONArray()
        for (i in 0 until tracks.length()) {
            val row = tracks.getJSONObject(i)
            if (row.has("audioFile")) {
                val entry = entries[row.getString("audioFile")] ?: continue
                if (entry.tree != current) continue
                row.put("path", entry.path).put("size", entry.size).put("checksum", entry.checksum)
            }
            saved.put(row)
        }
        check(saved.length() != 0 || previous == null ||
            JSONObject(previous.toString(Charsets.UTF_8)).getJSONArray("tracks").length() == 0)
        input.put("tracks", saved)
        val bytes = input.toString().toByteArray()
        check(bytes.size <= LibraryBackup.MAX_BYTES)
        replaceBackup(current, bytes)
        return checksum(bytes.inputStream()).also { revision = it }
    }

    private fun replaceBackup(tree: Uri, bytes: ByteArray) {
        val parent = root(tree)
        val old = backupFile(tree, BACKUP)
        val previous = backupFile(tree, PREVIOUS)
        val temp = checkNotNull(DocumentsContract.createDocument(resolver, parent, "application/octet-stream", TEMP))
        var renamed: Uri? = null
        var promoted: Uri? = null
        try {
            checkNotNull(resolver.openOutputStream(temp, "w")).use { it.write(bytes) }
            check(read(temp).contentEquals(bytes))
            if (old != null) {
                val name = if (previous == null) PREVIOUS else "$PREVIOUS-${java.util.UUID.randomUUID()}"
                renamed = checkNotNull(DocumentsContract.renameDocument(resolver, old, name))
            }
            val updated = checkNotNull(DocumentsContract.renameDocument(resolver, temp, BACKUP))
            promoted = updated
            check(backupFile(tree, BACKUP) == updated && read(updated).contentEquals(bytes))
        } catch (error: Exception) {
            runCatching { DocumentsContract.deleteDocument(resolver, promoted ?: temp) }
            renamed?.let { runCatching { DocumentsContract.renameDocument(resolver, it, BACKUP) } }
            throw error
        }
        (renamed ?: previous)?.let { runCatching { DocumentsContract.deleteDocument(resolver, it) } }
    }
}
