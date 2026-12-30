package com.openfy.player.online

import android.app.Activity
import android.content.Context
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.openfy.player.MainActivity
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** A real file, a real decoder and the real page: the JVM tests cannot tell whether anything plays. */
@RunWith(AndroidJUnit4::class)
class RealPlaybackTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app: Context = instrumentation.targetContext

    private fun install(asset: String, name: String) {
        val folder = File(app.noBackupFilesDir, "audio").apply { mkdirs() }
        instrumentation.context.assets.open(asset).use { input ->
            File(folder, name).outputStream().use { input.copyTo(it) }
        }
    }

    private fun webView(view: View): WebView? = when (view) {
        is WebView -> view
        is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { webView(view.getChildAt(it)) }
        else -> null
    }

    private fun evaluate(scenario: ActivityScenario<MainActivity>, script: String): Any? {
        val done = CountDownLatch(1)
        var answer = "null"
        scenario.onActivity { activity: Activity ->
            webView(activity.window.decorView)!!.evaluateJavascript(script) {
                answer = it ?: "null"
                done.countDown()
            }
        }
        assertTrue("the page did not answer", done.await(15, TimeUnit.SECONDS))
        return JSONTokener(answer).nextValue()
    }

    /** Runs a plugin call from the page and waits for its answer. */
    private fun plugin(scenario: ActivityScenario<MainActivity>, method: String, options: JSONObject = JSONObject()): JSONObject {
        evaluate(scenario, """window.__answer = null;
            Capacitor.nativePromise('OpenFyOnline', '$method', $options)
              .then(value => { window.__answer = JSON.stringify({ value: value || {} }); },
                    error => { window.__answer = JSON.stringify({ error: String(error.code || error.message) }); }); 0""")
        val end = SystemClock.elapsedRealtime() + 15_000
        while (SystemClock.elapsedRealtime() < end) {
            val answer = evaluate(scenario, "window.__answer") as? String
            if (answer != null) return JSONObject(answer).also {
                assertTrue("$method: $answer", it.has("value"))
            }.getJSONObject("value")
            SystemClock.sleep(100)
        }
        throw AssertionError("$method never answered")
    }

    private fun play(asset: String, name: String) {
        install(asset, name)
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            val end = SystemClock.elapsedRealtime() + 60_000
            while (evaluate(scenario, "typeof Capacitor === 'object' && document.readyState === 'complete'") != true) {
                assertTrue("the page never opened", SystemClock.elapsedRealtime() < end)
                SystemClock.sleep(250)
            }
            val item = JSONObject().put("itemId", "item-$name").put("trackId", "Baixadas/[$name]").put("audioFile", name)
                .put("title", "Tom").put("artist", "Teste").put("album", "Teste").put("duration", 8)
            plugin(scenario, "setQueue", JSONObject().put("items", org.json.JSONArray().put(item))
                .put("index", 0).put("position", 0).put("play", true))
            // At once, while the song still loads.
            plugin(scenario, "setPlayerOptions", JSONObject().put("guitar", true))
            plugin(scenario, "playerCommand", JSONObject().put("action", "setLoop").put("a", 5).put("b", 7))
            plugin(scenario, "playerCommand", JSONObject().put("action", "clearLoop"))
            var state = JSONObject()
            val limit = SystemClock.elapsedRealtime() + 20_000
            while (SystemClock.elapsedRealtime() < limit) {
                state = plugin(scenario, "getPlayerState")
                if (state.getBoolean("playing") && state.getDouble("position") > 1.5) break
                SystemClock.sleep(250)
            }
            assertTrue("it never played: $state", state.getDouble("position") > 1.5)
            assertEquals(8.0, state.getDouble("duration"), 0.3)
            loop(scenario)
            plugin(scenario, "playerCommand", JSONObject().put("action", "pause"))
            plugin(scenario, "stopPlayback")
        }
    }

    /** Three semitones up and one second over and over, through the real decoder. */
    private fun loop(scenario: ActivityScenario<MainActivity>) {
        plugin(scenario, "setPlayerOptions", JSONObject().put("guitar", true).put("pitch", 3))
        plugin(scenario, "playerCommand", JSONObject().put("action", "setLoop").put("a", 2).put("b", 3))
        plugin(scenario, "playerCommand", JSONObject().put("action", "seek").put("position", 2))
        val seen = mutableListOf<Double>()
        val end = SystemClock.elapsedRealtime() + 6_000
        while (SystemClock.elapsedRealtime() < end) {
            val state = plugin(scenario, "getPlayerState")
            assertEquals(3, state.getInt("pitch"))
            seen += state.getDouble("position")
            SystemClock.sleep(100)
        }
        assertTrue("it left the loop: $seen", seen.all { it in 1.9..3.4 })
        assertTrue("it never came back: $seen", seen.zipWithNext().count { (before, after) -> after < before - 0.3 } >= 2)
        plugin(scenario, "setPlayerOptions", JSONObject().put("guitar", false).put("pitch", 0))
    }

    @Test
    fun playsADownloadedSong() = play("tone.m4a", "toneAAAAAAA.m4a")

    @Test
    fun playsTheOpusFallback() = play("tone.webm", "toneBBBBBBB.webm")
}
