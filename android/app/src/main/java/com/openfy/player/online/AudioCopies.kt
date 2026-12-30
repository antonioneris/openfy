package com.openfy.player.online

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID

class AudioCopies(private val store: AudioStore) {
    companion object {
        const val MAX_CHUNK = 512 * 1024
        const val MAX_SIZE = 4L * 1024 * 1024 * 1024
    }

    private data class Copy(val file: File, val extension: String, val size: Long)
    private val active = mutableMapOf<String, Copy>()

    init {
        store.imports.listFiles()?.filter { it.name.endsWith(".part") }?.forEach { it.delete() }
    }

    private fun checkSpace(size: Long) {
        if (store.imports.usableSpace < size) throw OnlineException(ErrorCode.NO_SPACE)
    }

    @Synchronized
    fun begin(id: String, name: String, size: Long) {
        if (name.length > 1024 || name.any { it.isISOControl() || it == '/' || it == '\\' || it == ':' } ||
            !FolderScanner.isAudio(name) || size !in 1..MAX_SIZE) Validation.invalid("fileName")
        val extension = FolderScanner.extensionOf(name)
        if (!store.imports.isDirectory && !store.imports.mkdirs() && !store.imports.isDirectory) {
            throw IOException("imports")
        }
        active.remove(id)?.file?.delete()
        checkSpace(size)
        val file = File(store.imports, "${UUID.randomUUID()}.part")
        if (!file.createNewFile()) throw IOException("part")
        active[id] = Copy(file, extension, size)
    }

    @Synchronized
    fun append(id: String, offset: Long, data: ByteArray) {
        val copy = active[id] ?: Validation.invalid("trackId")
        if (data.size !in 1..MAX_CHUNK || offset != copy.file.length() ||
            offset > copy.size - data.size) Validation.invalid("offset")
        checkSpace(data.size.toLong())
        FileOutputStream(copy.file, true).use { it.write(data) }
    }

    @Synchronized
    fun finish(id: String, hash: String): AudioFile {
        val copy = active[id] ?: Validation.invalid("trackId")
        if (hash.length != 64 || !Regex("[a-fA-F0-9]{64}").matches(hash) || copy.file.length() != copy.size) {
            Validation.invalid("sha256")
        }
        val digest = MessageDigest.getInstance("SHA-256")
        copy.file.inputStream().use { input ->
            val bytes = ByteArray(64 * 1024)
            while (true) {
                val count = input.read(bytes)
                if (count < 0) break
                digest.update(bytes, 0, count)
            }
        }
        val actual = digest.digest().joinToString("") { "%02x".format(it) }
        if (!actual.equals(hash, ignoreCase = true)) Validation.invalid("sha256")
        val existing = store.imports.listFiles()?.firstOrNull {
            it.name.startsWith("$actual.") && Validation.imported(it.name) && it.length() == copy.size
        }
        val target = existing ?: store.resolve("$actual.${copy.extension}")
        if (existing != null) {
            copy.file.delete()
        } else {
            FileOutputStream(copy.file, true).use { it.fd.sync() }
            if (!copy.file.renameTo(target)) throw IOException("rename")
        }
        active.remove(id)
        return store.get(target.name)
    }
}
