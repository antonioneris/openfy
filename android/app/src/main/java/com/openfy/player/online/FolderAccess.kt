package com.openfy.player.online

import android.content.ContentResolver
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import java.io.File
import java.io.FileOutputStream
import java.util.UUID

/**
 * The folder picked for import. It needs no storage permission, and the web side
 * only ever holds opaque ids. One copy at a time lives in the cache.
 */
class FolderAccess(private val resolver: ContentResolver, private val cache: File) {

    class Picked(val name: String, val files: List<Pair<String, ScannedFile>>)

    private var tree: Uri? = null
    private var byId: Map<String, ScannedFile> = emptyMap()

    @Synchronized
    fun open(treeUri: Uri): Picked {
        release()
        val rootId = DocumentsContract.getTreeDocumentId(treeUri)
        val files = FolderScanner.scan(rootId) { children(treeUri, it) }
        val session = UUID.randomUUID().toString().take(8)
        val entries = files.mapIndexed { index, file -> "$session-$index" to file }
        tree = treeUri
        byId = entries.toMap()
        return Picked(nameOf(treeUri, rootId), entries)
    }

    /** Copies one file to the cache, replacing the previous copy. */
    @Synchronized
    fun read(fileId: String): Pair<File, String> {
        val file = byId[Validation.fileId(fileId)]
        val treeUri = tree
        if (file == null || treeUri == null) throw OnlineException(ErrorCode.NOT_FOUND)
        clearCache()
        cache.mkdirs()
        // Named by the id, never by the name from the provider.
        val target = File(cache, "$fileId.${FolderScanner.extensionOf(file.name)}")
        try {
            val document = DocumentsContract.buildDocumentUriUsingTree(treeUri, file.documentId)
            val input = resolver.openInputStream(document) ?: throw OnlineException(ErrorCode.NOT_FOUND)
            input.use { source -> FileOutputStream(target).use { source.copyTo(it) } }
        } catch (error: Exception) {
            target.delete()
            if (error is java.io.FileNotFoundException) throw OnlineException(ErrorCode.NOT_FOUND)
            if (Errors.isNoSpace(error)) throw OnlineException(ErrorCode.NO_SPACE)
            throw error as? OnlineException ?: OnlineException(ErrorCode.UNKNOWN, ErrorData(Errors.describe(error)))
        }
        return target to FolderScanner.mimeTypeOf(file.name)
    }

    @Synchronized
    fun release() {
        tree = null
        byId = emptyMap()
        clearCache()
    }

    @Synchronized
    fun clearCache() {
        cache.listFiles()?.forEach { it.delete() }
    }

    internal fun children(treeUri: Uri, folderId: String): List<DocumentEntry> {
        val uri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, folderId)
        val columns = arrayOf(
            Document.COLUMN_DOCUMENT_ID,
            Document.COLUMN_DISPLAY_NAME,
            Document.COLUMN_MIME_TYPE,
            Document.COLUMN_SIZE,
            Document.COLUMN_LAST_MODIFIED
        )
        val entries = mutableListOf<DocumentEntry>()
        checkNotNull(resolver.query(uri, columns, null, null, null)).use { cursor ->
            while (cursor.moveToNext()) {
                val documentId = cursor.getString(0) ?: continue
                val name = cursor.getString(1) ?: continue
                val mimeType = cursor.getString(2).orEmpty()
                entries.add(
                    DocumentEntry(
                        documentId, name, mimeType, cursor.getLong(3), cursor.getLong(4),
                        mimeType == Document.MIME_TYPE_DIR
                    )
                )
            }
        }
        return entries
    }

    private fun nameOf(treeUri: Uri, rootId: String): String {
        val uri = DocumentsContract.buildDocumentUriUsingTree(treeUri, rootId)
        val columns = arrayOf(Document.COLUMN_DISPLAY_NAME)
        val name = resolver.query(uri, columns, null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) cursor.getString(0) else null
        }
        return name ?: "Pasta"
    }
}
