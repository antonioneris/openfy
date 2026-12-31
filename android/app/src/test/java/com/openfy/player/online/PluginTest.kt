package com.openfy.player.online

import java.io.ByteArrayInputStream
import java.io.File
import java.util.Collections
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private fun unquote(code: String) =
    JSONTokener(code.substringAfter('(').substringBeforeLast(')')).nextValue() as String

/**
 * Stands in for the sandbox with ready answers. A package here already is what the
 * runtime's check would give back, and clean returns the value as it came.
 */
private class FakeScripts : ScriptFactory {
    var created = 0
    var closed = 0
    var ready: () -> String = { "search,suggest,collection,audio" }
    /** Answers of take, in order; then [forever]. */
    val takes = ArrayDeque<() -> String>()
    var forever: String? = null
    val started = mutableListOf<JSONObject>()
    val delivered = mutableListOf<JSONObject>()
    var broken = false
    /** The longest wait asked of any script. */
    var longestWait = 0L

    override fun create(waitMs: Long): ScriptContext {
        created++
        return object : ScriptContext {
            override fun evaluate(code: String, waitMs: Long): String = when {
                waitMs.also { longestWait = maxOf(longestWait, it) } <= 0 -> throw AssertionError("no time left")
                code.startsWith("__openfy.check(") ->
                    JSONObject().put("value", JSONObject(unquote(code))).toString()
                code.startsWith("__openfy.clean(") ->
                    JSONObject().put("value", JSONObject(unquote(code)).get("value")).toString()
                code.startsWith("__openfy.start(") -> "".also { started.add(JSONObject(unquote(code))) }
                code.startsWith("__openfy.take(") -> takes.removeFirstOrNull()?.invoke() ?: forever!!
                code.startsWith("__openfy.deliver(") -> "".also { delivered.add(JSONObject(unquote(code))) }
                code == "__openfy.ready()" -> ready()
                else -> {
                    if (broken && code.startsWith("code")) {
                        throw OnlineException(ErrorCode.EXTRACTOR_OUTDATED, ErrorData(detail = "SyntaxError"))
                    }
                    ""
                }
            }

            override fun close() {
                closed++
            }
        }
    }
}

/** Records every request and answers from [answer]. */
private class FakeWeb : AudioHttp {
    val requests: MutableList<String> = Collections.synchronizedList(mutableListOf())
    var headers = emptyMap<String, String>()
    var body: String? = null
    var answer: (String) -> AudioResponse = { status(200, body = "hi".toByteArray()) }

    override fun get(url: String, headers: Map<String, String>, abort: Abort) =
        send("GET", url, headers, null, abort)

    override fun send(
        method: String,
        url: String,
        headers: Map<String, String>,
        body: ByteArray?,
        abort: Abort
    ): AudioResponse {
        requests.add("$method $url")
        this.headers = headers
        this.body = body?.let { String(it) }
        return answer(url)
    }
}

private fun pack(
    id: String = "demo",
    version: String = "1.0.0",
    capabilities: List<String> = listOf("search", "collection", "audio"),
    hosts: List<String> = listOf("api.example.com", "*.cdn.example.com"),
    updateUrl: String = "",
    secretRegion: Boolean = false,
    secretKey: Boolean = true
): String = JSONObject()
    .put(
        "manifest",
        JSONObject().put("id", id).put("name", "Demo").put("version", version).put("updateUrl", updateUrl)
            .put("capabilities", JSONArray(capabilities)).put("hosts", JSONArray(hosts))
            .put(
                "settings",
                JSONArray()
                    .put(JSONObject().put("key", "region").put("label", "Região").put("secret", secretRegion))
                    .put(JSONObject().put("key", "apiKey").put("label", "Chave").put("secret", secretKey))
            )
    )
    .put("code", "code")
    .toString()

private fun result(value: Any) = JSONObject().put("requests", JSONArray())
    .put("result", JSONObject().put("value", value)).toString()

private fun failing(code: String) = JSONObject().put("requests", JSONArray())
    .put("result", JSONObject().put("error", JSONObject().put("code", code).put("detail", "why"))).toString()

private fun asks(vararg requests: JSONObject) = JSONObject().put("requests", JSONArray(requests.toList()))
    .put("result", JSONObject.NULL).toString()

private fun get(id: Int, url: String, headers: JSONObject = JSONObject()) = JSONObject()
    .put("id", id).put("url", url).put("method", "GET").put("headers", headers).put("body", JSONObject.NULL)

class PluginTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val scripts = FakeScripts()
    private val web = FakeWeb()
    private val engine = PluginEngine(scripts, { "runtime" }, web)
    private val store by lazy { open() }
    private val source by lazy { PluginSource(store, engine) }

    private fun open(on: PluginEngine = engine) = PluginStore(File(folder.root, "plugins"), on, web)

    private fun install(text: String = pack()) = store.install(store.previewData(text).getString("token"))

    private fun call(kind: String = "search") = engine.call(store.active(kind)!!, kind, JSONObject().put("query", "a"))

    /** The answers delivered to the plugin, by request id. */
    private fun answers(): Map<Int, JSONObject> = scripts.delivered.flatMap { delivery ->
        val list = delivery.getJSONArray("answers")
        List(list.length()) { list.getJSONObject(it) }
    }.associateBy { it.getInt("id") }

    private fun refused(id: Int) = answers().getValue(id).getJSONObject("error")

    @Test
    fun makesTheRequestsAndDeliversTheAnswersUntilThereIsAResult() {
        install()
        web.answer = {
            AudioResponse(
                404, { null }, ByteArrayInputStream("não".toByteArray()),
                all = { mapOf("content-type" to "text/plain", "set-cookie" to "a=b") }
            )
        }
        val headers = JSONObject().put("X-Ok", "1").put("Cookie", "a").put("Host", "evil").put("Sec-Fetch", "x")
            .put("Proxy-Auth", "x").put("Origin-Trial", "x").put("Bad Name", "x").put("X-Line", "a\r\nb")
        scripts.takes.add { asks(get(1, "https://api.example.com/a", headers)) }
        scripts.takes.add { asks() }
        scripts.takes.add { result(JSONObject().put("done", true)) }

        assertTrue(call().getBoolean("done"))

        assertEquals(listOf("GET https://api.example.com/a"), web.requests)
        assertEquals(mapOf("X-Ok" to "1"), web.headers)
        val response = answers().getValue(1).getJSONObject("response")
        assertEquals(404, response.getInt("status"))
        assertEquals("não", response.getString("text"))
        assertEquals("""{"content-type":"text/plain"}""", response.getJSONObject("headers").toString())
        assertEquals("search", scripts.started.single().getString("kind"))
    }

    @Test
    fun refusesForbiddenServersAndRedirectsOutOfThem() {
        install()
        web.answer = { url ->
            when {
                url.endsWith("/away") -> status(302, mapOf("Location" to "https://evil.test/x"))
                url.endsWith("/near") -> status(302, mapOf("Location" to "https://a.cdn.example.com/x"))
                else -> status(200)
            }
        }
        scripts.takes.add {
            asks(
                get(1, "https://evil.test/a"),
                get(2, "http://api.example.com/a"),
                get(3, "https://cdn.example.com/a"),
                get(4, "https://api.example.com/away"),
                get(5, "https://api.example.com/near")
            )
        }
        scripts.takes.add { result(JSONObject()) }

        call()

        for (id in 1..4) assertEquals("INVALID_INPUT", refused(id).getString("code"))
        assertEquals("host not allowed: evil.test", refused(1).getString("detail"))
        assertEquals("host not allowed: evil.test", refused(4).getString("detail"))
        assertEquals(
            "https://a.cdn.example.com/x",
            answers().getValue(5).getJSONObject("response").getString("url")
        )
        assertFalse(web.requests.any { "evil" in it })
    }

    @Test
    fun aRedirectedPostGoesOnAsAGet() {
        install()
        for (code in listOf(301, 302, 303, 307)) {
            web.requests.clear()
            web.answer = { url -> if (url.endsWith("/a")) status(code, mapOf("Location" to "/b")) else status(200) }
            scripts.takes.add { asks(get(1, "https://api.example.com/a").put("method", "POST").put("body", "x=1")) }
            scripts.takes.add { result(JSONObject()) }

            call()

            val followed = if (code == 307) "POST" else "GET"
            assertEquals(listOf("POST https://api.example.com/a", "$followed https://api.example.com/b"), web.requests)
            assertEquals(if (code == 307) "x=1" else null, web.body)
        }
    }

    @Test
    fun onlyGetAndPostAreMade() {
        install()
        scripts.takes.add { asks(get(1, "https://api.example.com/c").put("method", "DELETE")) }
        scripts.takes.add { result(JSONObject()) }

        call()

        assertEquals("INVALID_INPUT", refused(1).getString("code"))
        assertTrue(web.requests.isEmpty())
    }

    @Test
    fun anAnswerOverSixteenMegabytesIsCut() {
        install()
        web.answer = { status(200, body = ByteArray((16 shl 20) + 1)) }
        scripts.takes.add { asks(get(1, "https://api.example.com/a")) }
        scripts.takes.add { result(JSONObject()) }

        call()

        assertEquals("INTERRUPTED", refused(1).getString("code"))
    }

    @Test
    fun tooManyRequestsEndTheCallAndTheContext() {
        install()
        val many = Array(100) { get(it, "https://api.example.com/$it") }
        scripts.forever = asks(*many)
        val before = scripts.closed

        val error = expectError(ErrorCode.INTERRUPTED) { call() }

        assertEquals("plugin timeout", error.data.detail)
        assertEquals(400, web.requests.size)
        assertTrue(scripts.closed > before)
    }

    @Test
    fun aCallThatTakesTooLongEndsAndStartsNoOtherRequest() {
        install()
        val quick = PluginEngine(scripts, { "runtime" }, web, timeoutMs = 100)
        val plugin = store.active("search")!!
        quick.activate(plugin.turn)
        web.answer = {
            Thread.sleep(300)
            status(200)
        }
        scripts.forever = asks(*Array(20) { get(it, "https://api.example.com/$it") })

        val error = expectError(ErrorCode.INTERRUPTED) { quick.call(plugin, "search", JSONObject()) }

        assertEquals("plugin timeout", error.data.detail)
        Thread.sleep(500)
        assertEquals(8, web.requests.size)
    }

    @Test
    fun aDeadContextIsTriedOnceMoreAndAStuckOneIsDropped() {
        install()
        scripts.takes.add { throw ScriptGone() }
        scripts.takes.add { result(JSONObject().put("ok", 1)) }
        assertEquals(1, call().getInt("ok"))

        scripts.takes.add { throw ScriptGone() }
        scripts.takes.add { throw ScriptGone() }
        expectError(ErrorCode.UNKNOWN) { call() }

        scripts.takes.add { throw ScriptTimeout() }
        expectError(ErrorCode.INTERRUPTED) { call() }
        val before = scripts.created
        scripts.takes.add { result(JSONObject()) }
        call()
        assertEquals(before + 1, scripts.created)
        // The next call reuses it.
        scripts.takes.add { result(JSONObject()) }
        call()
        assertEquals(before + 1, scripts.created)
    }

    @Test
    fun javaScriptSaysOnlyTheListedCodes() {
        install()
        scripts.takes.add { failing("RATE_LIMITED") }
        assertEquals("why", expectError(ErrorCode.RATE_LIMITED) { call() }.data.detail)
        for (code in listOf("NO_PLUGIN", "CANCELLED", "NO_SPACE", "UNKNOWN", "SOMETHING")) {
            scripts.takes.add { failing(code) }
            expectError(ErrorCode.EXTRACTOR_OUTDATED) { call() }
        }
    }

    @Test
    fun aCallBelongsToThePluginThatWasOnWhenItStarted() {
        install()
        val old = store.active("search")!!
        for (change in listOf<() -> Unit>(
            { store.setEnabled("demo", false) },
            { install(pack(id = "other")) },
            { install(pack(version = "1.0.1")) },
            { store.remove("demo") }
        )) {
            store.setEnabled("demo", true)
            val running = store.active("search")!!
            scripts.takes.clear()
            scripts.takes.add {
                change()
                result(JSONObject())
            }
            val error = expectError(ErrorCode.NO_PLUGIN) { engine.call(running, "search", JSONObject()) }
            assertEquals("plugin changed", error.data.detail)
        }
        // A late call does not bring back the old context.
        val before = scripts.created
        expectError(ErrorCode.NO_PLUGIN) { engine.call(old, "search", JSONObject()) }
        assertEquals(before, scripts.created)
    }

    @Test
    fun theAudioFoundIsCurrentOnlyWhileItsPluginIsOn() {
        install()
        scripts.takes.add {
            result(
                JSONObject().put("url", "https://a.cdn.example.com/x").put("format", "m4a")
                    .put("headers", JSONObject()).put("size", 10).put("version", 1).put("duration", JSONObject.NULL)
            )
        }
        val audio = source.resolveAudio(request()) { false }
        assertTrue(audio.candidate.isCurrent())
        store.setEnabled("demo", false)
        assertFalse(audio.candidate.isCurrent())
    }

    @Test
    fun withoutAPluginThatDoesItThereIsNoCall() {
        expectError(ErrorCode.NO_PLUGIN) { source.search("a") }
        assertFalse(source.hasAudio())
        install(pack(capabilities = listOf("search")))
        expectError(ErrorCode.NO_PLUGIN) { source.collection("abc") { false } }
        expectError(ErrorCode.NO_PLUGIN) { source.resolveAudio(request()) { false } }
        assertFalse(source.hasAudio())
    }

    @Test
    fun readsACollectionAndTheAudioOfASong() {
        install()
        val song = JSONObject().put("videoId", "s1").put("name", "Um")
            .put("artist", JSONObject().put("artistId", JSONObject.NULL).put("name", "Ana"))
            .put("album", JSONObject().put("albumId", "").put("name", "Disco"))
            .put("duration", JSONObject.NULL).put("thumbnails", JSONArray())
        val page = JSONObject().put("type", "ALBUM").put("playlistId", "p1").put("name", "Disco")
            .put("year", 1999).put("artist", JSONObject().put("artistId", "a1").put("name", "Ana"))
            .put("thumbnails", JSONArray()).put("tracks", JSONArray().put(song))
            .put("skipped", 1).put("truncated", false)
        scripts.takes.add { result(page) }

        val collection = source.collection("p1") { false }

        assertEquals(1999, collection.year)
        assertNull(collection.tracks.single().artistId)
        assertEquals("Disco", collection.tracks.single().albumName)

        scripts.takes.add {
            result(
                JSONObject().put("url", "https://a.cdn.example.com/x").put("format", "mp3")
                    .put("headers", JSONObject().put("User-Agent", "p").put("Cookie", "c"))
                    .put("size", JSONObject.NULL).put("version", 7).put("duration", 90)
            )
        }
        val audio = source.resolveAudio(request()) { false }

        assertEquals(90L, audio.duration)
        assertEquals(Container.MP3, audio.candidate.container)
        assertEquals(7, audio.candidate.itag)
        assertEquals(-1L, audio.candidate.contentLength)
        assertEquals(mapOf("User-Agent" to "p"), audio.candidate.headers)
        assertEquals(listOf("api.example.com", "*.cdn.example.com"), audio.candidate.hosts)
        val args = scripts.started.last().getJSONObject("args")
        assertEquals("""["m4a","mp3"]""", args.getJSONArray("formats").toString())
    }

    @Test
    fun installsOnlyWhatTheLastPreviewShowed() {
        val first = store.previewData(pack()).getString("token")
        store.previewData(pack(version = "1.0.1"))
        expectError(ErrorCode.INVALID_INPUT) { store.install(first) }
        assertEquals(0, store.list().length())

        install()
        assertTrue(store.list().getJSONObject(0).getBoolean("enabled"))
        expectError(ErrorCode.INVALID_INPUT) { store.install(first) }
    }

    @Test
    fun refusesACodeThatDoesNotLoadOrDoWhatItDeclares() {
        scripts.ready = { "search" }
        expectError(ErrorCode.INVALID_INPUT) { store.previewData(pack()) }
        // The time to load covers ready() too.
        scripts.ready = { throw ScriptTimeout() }
        expectError(ErrorCode.INVALID_INPUT) { store.previewData(pack()) }
        scripts.broken = true
        expectError(ErrorCode.INVALID_INPUT) { store.previewData(pack(capabilities = listOf("search"))) }
    }

    @Test
    fun onlyOnePluginIsOnAndTheChoiceSurvivesARestart() {
        var changes = 0
        store.listeners.add { changes++ }
        install()
        install(pack(id = "other"))
        assertEquals("other", store.active("search")!!.id)
        store.setEnabled("demo", true)
        assertEquals("demo", open().active("search")!!.id)
        store.setEnabled("demo", false)
        assertNull(open().active("search"))
        store.remove("demo")
        assertEquals(1, open().list().length())
        expectError(ErrorCode.INVALID_INPUT) { store.remove("demo") }
        assertEquals(5, changes)
    }

    @Test
    fun aSecretNeverComesBack() {
        install()
        store.setSettings("demo", JSONObject().put("apiKey", "s3cret").put("region", "br"))

        val info = store.list().getJSONObject(0)

        assertEquals("", info.getJSONObject("values").getString("apiKey"))
        assertEquals("br", info.getJSONObject("values").getString("region"))
        assertEquals(2, info.getJSONArray("filled").length())
        assertFalse(store.list().toString().contains("s3cret"))
        // The plugin still gets it.
        scripts.takes.add { result(JSONObject()) }
        call()
        assertEquals("s3cret", scripts.started.last().getJSONObject("settings").getString("apiKey"))

        // Empty erases; what is not sent stays.
        store.setSettings("demo", JSONObject().put("apiKey", ""))
        val after = store.list().getJSONObject(0)
        assertEquals("""["region"]""", after.getJSONArray("filled").toString())
        assertEquals("br", after.getJSONObject("values").getString("region"))
        expectError(ErrorCode.INVALID_INPUT) { store.setSettings("demo", JSONObject().put("other", "x")) }
        expectError(ErrorCode.INVALID_INPUT) {
            store.setSettings("demo", JSONObject().put("region", "a".repeat(501)))
        }
    }

    @Test
    fun aFieldThatStopsOrStartsBeingSecretLosesItsValue() {
        install()
        store.setSettings("demo", JSONObject().put("apiKey", "s3cret").put("region", "br"))

        install(pack(version = "1.0.1", secretKey = false, secretRegion = true))

        assertEquals(0, store.list().getJSONObject(0).getJSONArray("filled").length())
        assertFalse(store.list().toString().contains("s3cret"))
    }

    @Test
    fun updatesFromItsAddressOnlyTheSamePluginAndOnlyWhenNewer() {
        install(pack(updateUrl = "https://updates.example.org/demo"))
        store.setSettings("demo", JSONObject().put("region", "br"))
        store.setEnabled("demo", false)
        fun serve(text: String) {
            web.answer = { status(200, body = text.toByteArray()) }
        }

        serve(pack())
        assertNull(store.previewUpdate("demo"))
        serve(pack(id = "other", version = "2.0.0"))
        expectError(ErrorCode.INVALID_INPUT) { store.previewUpdate("demo") }
        serve(pack(version = "1.0.10"))
        val preview = store.previewUpdate("demo")!!
        assertEquals("1.0.0", preview.getString("installedVersion"))
        store.install(preview.getString("token"))

        val info = store.list().getJSONObject(0)
        assertEquals("1.0.10", info.getString("version"))
        assertFalse(info.getBoolean("enabled"))
        assertEquals("br", info.getJSONObject("values").getString("region"))
    }

    @Test
    fun aPreviewListsTheServersTheInstalledVersionCannotReach() {
        assertEquals(0, store.previewData(pack()).getJSONArray("newHosts").length())
        install(pack(hosts = listOf("a.com", "*.b.com")))

        val hosts = listOf("a.com", "*.a.com", "x.b.com", "*.x.b.com", "*.b.com", "b.com")
        val added = store.previewData(pack(version = "1.0.1", hosts = hosts)).getJSONArray("newHosts")

        assertEquals("""["*.a.com","b.com"]""", added.toString())
        install(pack(version = "1.0.2", hosts = listOf("*.c.com")))
        assertEquals(
            """["c.com"]""",
            store.previewData(pack(version = "1.0.3", hosts = listOf("c.com"))).getJSONArray("newHosts").toString()
        )
    }

    @Test
    fun aPreviewByAddressIsPublicHttpsAndSmall() {
        expectError(ErrorCode.INVALID_INPUT) { store.previewUrl("https://192.168.0.2/p") }
        assertTrue(web.requests.isEmpty())
        web.answer = { status(200, body = ByteArray(1_500_001)) }
        expectError(ErrorCode.INTERRUPTED) { store.previewUrl("https://example.org/p") }
        expectError(ErrorCode.INVALID_INPUT) { store.previewData("a".repeat(1_500_001)) }
    }

    @Test
    fun offAndOnAgainEndsACallWithAPendingRequest() {
        install()
        val running = store.active("search")!!
        web.answer = {
            store.setEnabled("demo", false)
            store.setEnabled("demo", true)
            status(200)
        }
        scripts.takes.add { asks(get(1, "https://api.example.com/a")) }
        scripts.takes.add { result(JSONObject()) }

        val error = expectError(ErrorCode.NO_PLUGIN) { engine.call(running, "search", JSONObject()) }

        assertEquals("plugin changed", error.data.detail)
        assertEquals(running.sha256, store.active("search")!!.sha256)
    }

    @Test
    fun settingsAndOtherPluginsDoNotEndTheActivation() {
        install()
        install(pack(id = "other"))
        store.setEnabled("demo", true)
        val turn = store.active("search")!!.turn
        store.setSettings("demo", JSONObject().put("region", "br"))
        store.setEnabled("demo", true)
        store.setEnabled("other", false)
        store.remove("other")
        assertEquals(turn, store.active("search")!!.turn)
    }

    @Test
    fun aDeadSandboxDoesNotStartTheTimeAgain() {
        install()
        val quick = PluginEngine(scripts, { "runtime" }, web, timeoutMs = 400)
        val plugin = store.active("search")!!
        quick.activate(plugin.turn)
        scripts.takes.add {
            Thread.sleep(300)
            throw ScriptGone()
        }
        scripts.takes.add {
            Thread.sleep(200)
            result(JSONObject())
        }

        val error = expectError(ErrorCode.INTERRUPTED) { quick.call(plugin, "search", JSONObject()) }

        assertEquals("plugin timeout", error.data.detail)
        assertTrue(scripts.longestWait <= 180_000)
    }

    @Test
    fun aResultThatComesTooLateIsNotAccepted() {
        install()
        val quick = PluginEngine(scripts, { "runtime" }, web, timeoutMs = 200)
        val plugin = store.active("search")!!
        quick.activate(plugin.turn)
        scripts.longestWait = 0
        scripts.takes.add {
            Thread.sleep(300)
            result(JSONObject())
        }

        expectError(ErrorCode.INTERRUPTED) { quick.call(plugin, "search", JSONObject()) }

        assertTrue(scripts.longestWait <= 200)
    }

    @Test
    fun theTimeOfARequestCoversAllItsRedirects() {
        fun fetch() = PluginHttp.fetch(
            web, "GET", "https://api.example.com/a", emptyMap(), null, Abort(), 100, totalMs = 200
        ) { true }
        web.answer = {
            Thread.sleep(90)
            status(302, mapOf("Location" to "/again"))
        }

        assertEquals("response too slow", expectError(ErrorCode.INTERRUPTED) { fetch() }.data.detail)
        assertTrue(web.requests.size <= 3)
    }

    @Test
    fun aBlockedRequestIsClosedWhenItsTimeEnds() {
        val closed = java.util.concurrent.CountDownLatch(1)
        val stuck = object : AudioHttp {
            override fun get(url: String, headers: Map<String, String>, abort: Abort): AudioResponse {
                abort.onAbort { closed.countDown() }
                assertTrue(closed.await(5, java.util.concurrent.TimeUnit.SECONDS))
                throw java.net.SocketException("Socket closed")
            }
        }

        try {
            PluginHttp.fetch(stuck, "GET", "https://api.example.com/a", emptyMap(), null, Abort(), 100, 100) { true }
            org.junit.Assert.fail()
        } catch (_: java.net.SocketException) {
            assertEquals(0L, closed.count)
        }
    }
}
