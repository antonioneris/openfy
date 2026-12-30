package com.openfy.player.online

/** One child of a folder in the system's document provider. */
data class DocumentEntry(
    val documentId: String,
    val name: String,
    val mimeType: String,
    val sizeBytes: Long,
    val lastModified: Long,
    val isDirectory: Boolean
)

data class ScannedFile(
    val documentId: String,
    val name: String,
    /** Relative to the picked folder, "" at its root. */
    val folder: String,
    val sizeBytes: Long,
    val lastModified: Long
)

/** Walks a picked folder and keeps only audio and .lrc files. */
object FolderScanner {
    const val MAX_FILES = 10_000
    private const val MAX_FOLDERS = 5_000
    private const val MAX_DEPTH = 20

    private val TYPES = mapOf(
        "mp3" to "audio/mpeg",
        "m4a" to "audio/mp4",
        "aac" to "audio/aac",
        "ogg" to "audio/ogg",
        "oga" to "audio/ogg",
        "opus" to "audio/ogg",
        "flac" to "audio/flac",
        "wav" to "audio/wav",
        "webm" to "audio/webm",
        "lrc" to "text/plain"
    )

    fun extensionOf(name: String): String = name.substringAfterLast('.', "").lowercase()

    fun isAudio(name: String): Boolean = isWanted(name) && extensionOf(name) != "lrc"

    fun isWanted(name: String): Boolean = !name.startsWith(".") && extensionOf(name) in TYPES

    fun mimeTypeOf(name: String): String = TYPES[extensionOf(name)] ?: "application/octet-stream"

    fun scan(rootId: String, children: (String) -> List<DocumentEntry>): List<ScannedFile> {
        val files = mutableListOf<ScannedFile>()
        val seen = hashSetOf(rootId)
        val pending = ArrayDeque<Triple<String, String, Int>>()
        pending.add(Triple(rootId, "", 0))
        while (pending.isNotEmpty() && files.size < MAX_FILES) {
            val (folderId, path, depth) = pending.removeFirst()
            for (entry in children(folderId)) {
                if (entry.isDirectory) {
                    val visit = !entry.name.startsWith(".") && depth < MAX_DEPTH &&
                        seen.size < MAX_FOLDERS && seen.add(entry.documentId)
                    if (visit) {
                        val child = if (path.isEmpty()) entry.name else "$path/${entry.name}"
                        pending.add(Triple(entry.documentId, child, depth + 1))
                    }
                } else if (isWanted(entry.name) && files.size < MAX_FILES) {
                    files.add(ScannedFile(entry.documentId, entry.name, path, entry.sizeBytes, entry.lastModified))
                }
            }
        }
        return files.sortedWith(compareBy<ScannedFile> { it.folder.lowercase() }.thenBy { it.name.lowercase() })
    }
}
