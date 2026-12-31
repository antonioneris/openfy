package com.openfy.player.online

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayInputStream
import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** The real sandbox of the system's WebView with the real runtime; only the server is fake. */
@RunWith(AndroidJUnit4::class)
class RealPluginTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext

    private val server = object : AudioHttp {
        override fun get(url: String, headers: Map<String, String>, abort: Abort): AudioResponse {
            val body = if (url.endsWith("big")) "x".repeat(3 * 1024 * 1024) else "olá \u2028 mundo"
            return AudioResponse(200, { null }, ByteArrayInputStream(body.toByteArray()))
        }
    }

    private val engine = PluginEngine(
        SandboxScripts(app, timeoutMs = 10_000),
        { app.assets.open("public/plugin-runtime.js").use { String(it.readBytes(), Charsets.UTF_8) } },
        server
    )
    private val directory = File(app.cacheDir, "plugin-test")
    private val store by lazy { PluginStore(directory, engine, server) }
    private val source by lazy { PluginSource(store, engine) }

    private val code = """
        openfy.plugin({
          async search(args, context) {
            const answer = await context.fetch('https://api.example.com/' + args.query);
            if (args.query === 'away') await context.fetch('https://evil.example.org/');
            return { songs: [
              { id: 'a', title: answer.text, artist: 'Ana' },
              { id: 'b', title: String(answer.text.length), artist: 'Ana' },
            ] };
          },
          suggest() { for (;;) {} },
        });
    """

    @Before
    fun install() {
        directory.deleteRecursively()
        val manifest = JSONObject().put("apiVersion", 1).put("id", "fake").put("name", "Fake")
            .put("version", "1.0.0").put("capabilities", JSONArray().put("search").put("suggest"))
            .put("hosts", JSONArray().put("api.example.com"))
        val pack = JSONObject().put("manifest", manifest).put("code", code).toString()
        store.install(store.previewData(pack).getString("token"))
    }

    @Test
    fun aPluginFetchesAndALargeAnswerCrosses() {
        assertEquals(listOf("olá   mundo", "11"), source.search("hello").songs.map { it.name })
        assertEquals((3 * 1024 * 1024).toString(), source.search("big").songs[1].name)
    }

    @Test
    fun anotherServerIsRefused() {
        try {
            source.search("away")
            fail()
        } catch (error: OnlineException) {
            assertEquals(ErrorCode.INVALID_INPUT, error.code)
        }
    }

    @Test
    fun anEndlessLoopEndsWithAnErrorAndTheNextCallWorks() {
        try {
            source.suggest("a")
            fail()
        } catch (error: OnlineException) {
            assertEquals(ErrorCode.INTERRUPTED, error.code)
        }
        assertEquals(2, source.search("hello").songs.size)
    }
}
