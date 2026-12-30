package com.openfy.player.online

import java.io.File
import java.io.IOException
import java.util.Properties

/**
 * The private audio folder. Final files are "<videoId>.<ext>", partial ones add
 * ".part", and "<videoId>.<ext>.meta" keeps the itag and duration.
 */
class AudioStore(private val directory: File, private val folder: MusicFolder? = null) {

    internal val imports = File(directory, "imports")

    fun nameFor(videoId: String, container: Container): String =
        "${Validation.videoId(videoId)}.${container.extension}"

    fun ensureDirectory() {
        if (!directory.isDirectory && !directory.mkdirs() && !directory.isDirectory) {
            throw OnlineException(ErrorCode.UNKNOWN, ErrorData(detail = "cannot create the audio folder"))
        }
    }

    /** Resolves a validated name and refuses anything that lands outside the folder. */
    fun resolve(name: String): File {
        val parent = if (Validation.imported(Validation.audioFile(name))) imports else directory
        val file = File(parent, name)
        if (file.canonicalFile.parentFile != parent.canonicalFile) {
            throw OnlineException(ErrorCode.INVALID_INPUT, ErrorData(detail = "audioFile"))
        }
        return file
    }

    fun partFor(name: String): File = File(directory, resolve(name).name + ".part")

    private fun metaFor(name: String): File = File(directory, "$name.meta")

    private fun containerOf(name: String): Container =
        if (name.endsWith(".webm")) Container.WEBM else Container.M4A

    fun find(name: String): AudioFile? {
        val file = resolve(name)
        val size = if (file.isFile) file.length() else 0L
        val imported = Validation.imported(name)
        val bytes = if (size > 0L) size else if (imported) return null else folder?.find(name)?.second ?: return null
        return AudioFile(name, FolderScanner.mimeTypeOf(name), bytes)
    }

    fun move(item: MoveItem) {
        if (Validation.imported(item.audioFile)) return
        try {
            folder?.move(item, resolve(item.audioFile), containerOf(item.audioFile).mimeType)
        } catch (_: Exception) {
            // The private file is already complete.
        }
    }

    fun get(name: String): AudioFile =
        find(name) ?: throw OnlineException(ErrorCode.NOT_FOUND)

    fun findDownload(videoId: String, allowWebm: Boolean): Download? {
        val containers = if (allowWebm) listOf(Container.M4A, Container.WEBM) else listOf(Container.M4A)
        for (container in containers) {
            val name = nameFor(videoId, container)
            val file = find(name) ?: continue
            val meta = readMeta(name)
            val defaultItag = if (container == Container.M4A) 140 else 251
            return Download(
                videoId,
                file,
                meta.getProperty("itag")?.toIntOrNull() ?: defaultItag,
                meta.getProperty("duration")?.toLongOrNull()
            )
        }
        return null
    }

    private fun readMeta(name: String): Properties {
        val properties = Properties()
        try {
            metaFor(name).takeIf { it.isFile }?.inputStream()?.use { properties.load(it) }
        } catch (ignored: IOException) {
            // The sidecar only refines what is returned; the audio is still good.
        }
        return properties
    }

    fun writeMeta(name: String, itag: Int, duration: Long?) {
        val properties = Properties()
        properties.setProperty("itag", itag.toString())
        if (duration != null) properties.setProperty("duration", duration.toString())
        try {
            metaFor(name).outputStream().use { properties.store(it, null) }
        } catch (ignored: IOException) {
            // Same as above.
        }
    }

    /** Returns the bytes freed; a missing file frees none. */
    fun delete(name: String): Long {
        val file = resolve(name)
        val size = if (file.isFile) file.length() else 0L
        if (file.exists() && !file.delete()) {
            throw OnlineException(ErrorCode.UNKNOWN, ErrorData(detail = "cannot delete the file"))
        }
        if (Validation.imported(name)) return size
        metaFor(name).delete()
        return size + (folder?.delete(name) ?: 0L)
    }

    /** Removes the partial files of one video, when nothing is writing them. */
    fun removeParts(videoId: String) {
        for (container in Container.values()) partFor(nameFor(videoId, container)).delete()
    }

    /** Removes partial files left by a closed app, except those being written now. */
    fun removeStaleParts(activeVideoIds: Set<String>) {
        directory.listFiles()?.forEach { file ->
            if (file.name.endsWith(".part") && file.name.substringBefore('.') !in activeVideoIds) {
                file.delete()
            }
        }
    }
}
