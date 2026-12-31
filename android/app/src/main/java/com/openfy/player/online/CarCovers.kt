package com.openfy.player.online

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.ParcelFileDescriptor
import android.os.Process
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import java.io.File
import java.io.FileNotFoundException
import java.security.MessageDigest

/** Who may browse and control the player from outside the app. */
object CarAccess {
    /** Android Auto, the Google app (voice) and Bluetooth of the phone. */
    private val KNOWN = setOf(
        "com.google.android.projection.gearhead",
        "com.google.android.googlequicksearchbox",
        "com.google.android.carassistant",
        "com.google.android.apps.automotive.templates.host",
        "com.google.android.bluetooth",
        "com.android.bluetooth",
        // The notification and the lock screen.
        "com.android.systemui"
    )

    /**
     * A name alone proves nothing: any app can choose one. These come with the phone, so the
     * package must belong to the caller and be a system app, updated or not.
     */
    fun isKnown(context: Context, name: String, uid: Int): Boolean {
        if (name !in KNOWN) return false
        val packages = context.packageManager
        if (packages.getPackagesForUid(uid)?.contains(name) != true) return false
        return try {
            val system = ApplicationInfo.FLAG_SYSTEM or ApplicationInfo.FLAG_UPDATED_SYSTEM_APP
            packages.getApplicationInfo(name, 0).flags and system != 0
        } catch (_: PackageManager.NameNotFoundException) {
            false
        }
    }
}

/**
 * Hands covers, and nothing else, to Android Auto: it only takes content:// pictures.
 * /library/<key> is a cover the page sent, /online/<key> one of a search result.
 */
class CarCoverProvider : ContentProvider() {
    override fun onCreate(): Boolean = true

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        val context = context ?: throw FileNotFoundException()
        val uid = Binder.getCallingUid()
        if (uid != Process.myUid() && uid != Process.SYSTEM_UID &&
            callingPackage?.let { CarAccess.isKnown(context, it, uid) } != true) throw SecurityException("covers")
        val path = uri.pathSegments
        if (mode != "r" || path.size != 2 || !CarLibrary.COVER_KEY.matches(path[1])) throw FileNotFoundException()
        val identity = Binder.clearCallingIdentity()
        val file = try {
            val graph = OnlineGraph.get(context)
            when (path[0]) {
                "library" -> graph.library.coverFile(path[1])
                "online" -> graph.thumbnails.file(path[1])
                else -> null
            }
        } finally {
            Binder.restoreCallingIdentity(identity)
        }
        return ParcelFileDescriptor.open(file ?: throw FileNotFoundException(), ParcelFileDescriptor.MODE_READ_ONLY)
    }

    override fun getType(uri: Uri): String = "image/*"
    override fun query(uri: Uri, columns: Array<String>?, where: String?, args: Array<String>?, order: String?): Cursor? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, where: String?, args: Array<String>?): Int = 0
    override fun update(uri: Uri, values: ContentValues?, where: String?, args: Array<String>?): Int = 0
}

/** Pictures of search results, fetched only when the car asks for one it was offered. */
class Thumbnails(private val directory: File, private val http: AudioHttp) {
    private val addresses = object : LinkedHashMap<String, String>() {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, String>) = size > 1000
    }

    /** The key for an address, or null when it is not on a public https server. */
    fun offer(url: String): String? {
        if (!Validation.isImageUrl(url)) return null
        val key = MessageDigest.getInstance("SHA-1").digest(url.toByteArray()).joinToString("") { "%02x".format(it) }
        synchronized(addresses) { addresses[key] = url }
        return key
    }

    fun file(key: String): File? {
        val file = File(directory, key)
        if (file.isFile) return file
        val url = synchronized(addresses) { addresses[key] } ?: return null
        val bytes = fetchImage(http, url) ?: return null
        if (!directory.isDirectory && !directory.mkdirs()) return null
        // Two requests may race for the same picture.
        val part = File.createTempFile(key, ".part", directory)
        part.writeBytes(bytes)
        if (!part.renameTo(file)) part.delete()
        return file.takeIf { it.isFile }
    }

    fun clear() {
        directory.listFiles()?.forEach { it.delete() }
    }
}
