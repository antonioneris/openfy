package com.openfy.player.online

import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList
import org.json.JSONArray
import org.json.JSONObject

/** One installed package. [settings] may hold secrets and never leaves the native side. */
class InstalledPlugin(
    val manifest: JSONObject,
    val code: String,
    val settings: Map<String, String>,
    val sha256: String,
    /** The activation it was taken from; see [PluginStore.active]. */
    val turn: Int = 0
) {
    val id: String = manifest.getString("id")
    val version: String = manifest.getString("version")
    val hosts: List<String> = strings(manifest.getJSONArray("hosts"))
    val capabilities: List<String> = strings(manifest.getJSONArray("capabilities"))
    val settingFields: List<JSONObject> = manifest.getJSONArray("settings").let { list ->
        List(list.length()) { list.getJSONObject(it) }
    }

    fun at(turn: Int) = InstalledPlugin(manifest, code, settings, sha256, turn)

    private fun strings(list: JSONArray) = List(list.length()) { list.getString(it) }
}

/** The installed plugins, one file each in a private folder; at most one is on. */
class PluginStore(private val directory: File, private val engine: PluginEngine, private val http: AudioHttp) {
    private class Pending(val manifest: JSONObject, val code: String, val token: String)

    /** Called after every change, outside the lock. */
    val listeners = CopyOnWriteArrayList<() -> Unit>()

    private val plugins = LinkedHashMap<String, InstalledPlugin>()
    private var enabled: String? = null

    /** Grows whenever the plugin that is on is turned on or off, changed, updated or removed. */
    private var turn = 0

    /** What the last preview showed: the only thing [install] accepts. */
    private var pending: Pending? = null

    init {
        directory.listFiles()?.filter { it.name.endsWith(SUFFIX) }?.sortedBy { it.name }?.forEach { file ->
            try {
                val stored = JSONObject(file.readText())
                val values = stored.getJSONObject("settings")
                val plugin = InstalledPlugin(
                    stored.getJSONObject("manifest"), stored.getString("code"),
                    values.keys().asSequence().associateWith { values.getString(it) }, stored.getString("sha256")
                )
                plugins[plugin.id] = plugin
            } catch (_: Exception) {
                // An unreadable file is as if not installed.
            }
        }
        // "_" cannot be in an id, so these names never collide with a plugin.
        enabled = File(directory, ENABLED).takeIf { it.isFile }?.readText()?.takeIf { it in plugins }
        announce()
    }

    /** Under this lock, so the engine never sees an older choice after a newer one. */
    private fun announce() = engine.activate(turn)

    /** The plugin that is on, if it does this. */
    @Synchronized
    fun active(capability: String): InstalledPlugin? =
        enabled?.let { plugins[it] }?.takeIf { capability in it.capabilities }?.at(turn)

    /** PluginInfo[] of src/plugins/types.ts. */
    @Synchronized
    fun list(): JSONArray {
        val list = JSONArray()
        for (plugin in plugins.values) {
            val info = JSONObject(plugin.manifest.toString())
            val secret = plugin.settingFields.filter { it.optBoolean("secret") }.map { it.getString("key") }.toSet()
            val values = JSONObject()
            val filled = JSONArray()
            for ((key, value) in plugin.settings) {
                values.put(key, if (key in secret) "" else value)
                filled.put(key)
            }
            list.put(info.put("enabled", plugin.id == enabled).put("values", values).put("filled", filled))
        }
        return list
    }

    fun previewData(data: String): JSONObject {
        if (data.length > MAX_PACKAGE || data.toByteArray().size > MAX_PACKAGE) Validation.invalid("plugin too large")
        return preview(data, null)!!
    }

    fun previewUrl(url: String): JSONObject = preview(download(url), null)!!

    /** null when the address of the installed plugin has nothing newer. */
    fun previewUpdate(id: String): JSONObject? {
        val installed = synchronized(this) { plugins[id] } ?: Validation.invalid("id")
        val url = installed.manifest.optString("updateUrl")
        if (url.isEmpty()) Validation.invalid("updateUrl")
        return preview(download(url), installed)
    }

    private fun download(url: String): String {
        val response = PluginHttp.fetch(
            http, "GET", url, mapOf("User-Agent" to "OpenFy"), null, Abort(), MAX_PACKAGE
        ) { true }
        if (response.status != 200) {
            throw OnlineException(ErrorCode.UNAVAILABLE, ErrorData(httpStatus = response.status))
        }
        return String(response.body, Charsets.UTF_8)
    }

    private fun preview(text: String, update: InstalledPlugin?): JSONObject? {
        val pack = engine.check(text)
        val manifest = pack.getJSONObject("manifest")
        val id = manifest.getString("id")
        if (update != null) {
            if (id != update.id) Validation.invalid("A atualização é de outro plugin.")
            if (!newer(manifest.getString("version"), update.version)) return null
        }
        val capabilities = manifest.getJSONArray("capabilities")
        val code = pack.getString("code")
        engine.verify(code, List(capabilities.length()) { capabilities.getString(it) })
        val token = sha256(text)
        val hosts = manifest.getJSONArray("hosts")
        synchronized(this) {
            pending = Pending(manifest, code, token)
            val installed = plugins[id]
            val added = JSONArray()
            if (installed != null) {
                for (i in 0 until hosts.length()) {
                    val host = hosts.getString(i)
                    if (!reaches(installed.hosts, host)) added.put(host)
                }
            }
            return JSONObject().put("manifest", manifest).put("token", token)
                .put("installedVersion", installed?.version ?: JSONObject.NULL).put("newHosts", added)
        }
    }

    /** "*.a.com" reaches "x.a.com" and "*.x.a.com", but not "a.com". */
    private fun reaches(hosts: List<String>, host: String): Boolean =
        host in hosts || hosts.any { it.startsWith("*.") && host.removePrefix("*.").endsWith(it.substring(1)) }

    fun install(token: String) {
        synchronized(this) {
            val next = pending?.takeIf { it.token == token } ?: Validation.invalid("token")
            val id = next.manifest.getString("id")
            val old = plugins[id]
            val fields = next.manifest.getJSONArray("settings")
            // A value goes on only while its field stays as secret, or as plain, as it was.
            val secrets = List(fields.length()) { fields.getJSONObject(it) }
                .associate { it.getString("key") to it.optBoolean("secret") }
            val before = old?.settingFields.orEmpty().associate { it.getString("key") to it.optBoolean("secret") }
            val kept = old?.settings.orEmpty().filterKeys { it in secrets && secrets[it] == before[it] }
            save(InstalledPlugin(next.manifest, next.code, kept, token))
            // A new plugin is turned on; an update stays as it was.
            if (old == null) turnOn(id) else if (enabled == id) turn++
            pending = null
            announce()
        }
        changed()
    }

    fun setEnabled(id: String, on: Boolean) {
        synchronized(this) {
            if (id !in plugins) Validation.invalid("id")
            if (on) turnOn(id) else if (enabled == id) turnOn(null)
            announce()
        }
        changed()
    }

    /** Only the keys given change; "" empties one. */
    fun setSettings(id: String, values: JSONObject) {
        synchronized(this) {
            val plugin = plugins[id] ?: Validation.invalid("id")
            val keys = plugin.settingFields.map { it.getString("key") }.toSet()
            val settings = LinkedHashMap(plugin.settings)
            for (key in values.keys()) {
                val value = values.opt(key) as? String
                if (key !in keys || value == null || value.length > MAX_SETTING) Validation.invalid("values")
                val clean = value.filterNot { it.isISOControl() }
                if (clean.isEmpty()) settings.remove(key) else settings[key] = clean
            }
            save(InstalledPlugin(plugin.manifest, plugin.code, settings, plugin.sha256))
        }
        changed()
    }

    fun remove(id: String) {
        synchronized(this) {
            if (id !in plugins) Validation.invalid("id")
            if (enabled == id) turnOn(null)
            val file = File(directory, id + SUFFIX)
            if (file.exists() && !file.delete()) {
                throw OnlineException(ErrorCode.UNKNOWN, ErrorData(detail = "cannot delete the plugin"))
            }
            plugins.remove(id)
            announce()
        }
        changed()
    }

    private fun changed() {
        listeners.forEach { it() }
    }

    private fun save(plugin: InstalledPlugin) {
        val settings = JSONObject()
        plugin.settings.forEach { (key, value) -> settings.put(key, value) }
        val stored = JSONObject().put("manifest", plugin.manifest).put("code", plugin.code)
            .put("settings", settings).put("sha256", plugin.sha256)
        write(plugin.id + SUFFIX, stored.toString())
        plugins[plugin.id] = plugin
    }

    private fun turnOn(id: String?) {
        write(ENABLED, id.orEmpty())
        if (id != enabled) turn++
        enabled = id
    }

    private fun write(name: String, text: String) {
        if (!directory.isDirectory && !directory.mkdirs()) {
            throw OnlineException(ErrorCode.UNKNOWN, ErrorData(detail = "cannot create the plugin folder"))
        }
        val part = File(directory, "_part")
        FileOutputStream(part).use {
            it.write(text.toByteArray())
            it.fd.sync()
        }
        if (!part.renameTo(File(directory, name))) {
            part.delete()
            throw OnlineException(ErrorCode.UNKNOWN, ErrorData(detail = "rename failed"))
        }
    }

    private fun newer(version: String, than: String): Boolean {
        val pairs = version.split('.').map { it.toInt() }.zip(than.split('.').map { it.toInt() })
        val first = pairs.firstOrNull { (a, b) -> a != b } ?: return false
        return first.first > first.second
    }

    private fun sha256(text: String): String =
        MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).joinToString("") { "%02x".format(it) }

    private companion object {
        const val SUFFIX = ".plugin"
        const val ENABLED = "_enabled"
        const val MAX_PACKAGE = 1_500_000
        const val MAX_SETTING = 500
    }
}
