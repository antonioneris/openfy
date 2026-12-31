package com.openfy.player.online

import android.content.Context
import android.os.Build
import androidx.javascriptengine.IsolateTerminatedException
import androidx.javascriptengine.JavaScriptIsolate
import androidx.javascriptengine.JavaScriptSandbox
import androidx.javascriptengine.SandboxDeadException
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** One isolated JavaScript context: no network, files or DOM. */
interface ScriptContext {
    /** The text the script ends with. Throws [ScriptGone] or [ScriptTimeout]. */
    fun evaluate(code: String, waitMs: Long): String
    fun close()
}

fun interface ScriptFactory {
    fun create(waitMs: Long): ScriptContext
}

/** The context or its process died; a new one may work. */
class ScriptGone : Exception("script context gone")

class ScriptTimeout : Exception("plugin timeout")

/** Contexts of androidx.javascriptengine, in one separate process for the whole app. */
class SandboxScripts(private val context: Context, private val timeoutMs: Long = 30_000) : ScriptFactory {

    override fun create(waitMs: Long): ScriptContext {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || !JavaScriptSandbox.isSupported()) throw tooOld()
        return try {
            isolate(minOf(waitMs, timeoutMs))
        } catch (_: IllegalStateException) {
            // The sandbox had died since it was last used.
            drop()
            isolate(minOf(waitMs, timeoutMs))
        } catch (_: TimeoutException) {
            throw ScriptTimeout()
        }
    }

    private fun isolate(waitMs: Long): ScriptContext {
        val sandbox = sandbox(waitMs)
        return Isolate(sandbox, sandbox.createIsolate())
    }

    private fun sandbox(waitMs: Long): JavaScriptSandbox = synchronized(SandboxScripts) { shared ?: connect(waitMs) }

    private fun connect(waitMs: Long): JavaScriptSandbox {
        val created = JavaScriptSandbox.createConnectedInstanceAsync(context.applicationContext)
            .get(waitMs, TimeUnit.MILLISECONDS)
        // Pages of a plugin are bigger than what one Binder transaction carries.
        if (!created.isFeatureSupported(JavaScriptSandbox.JS_FEATURE_EVALUATE_WITHOUT_TRANSACTION_LIMIT)) {
            created.close()
            throw tooOld()
        }
        shared = created
        return created
    }

    private fun drop(dead: JavaScriptSandbox? = null): Unit = synchronized(SandboxScripts) {
        val current = shared
        if (current != null && (dead == null || current === dead)) {
            shared = null
            current.close()
        }
    }

    private fun tooOld() = OnlineException(ErrorCode.UNKNOWN, ErrorData(detail = "webview too old"))

    private inner class Isolate(
        private val sandbox: JavaScriptSandbox,
        private val isolate: JavaScriptIsolate
    ) : ScriptContext {
        override fun evaluate(code: String, waitMs: Long): String = try {
            isolate.evaluateJavaScriptAsync(code).get(minOf(waitMs, timeoutMs), TimeUnit.MILLISECONDS)
        } catch (_: TimeoutException) {
            // Without this feature, closing the isolate would leave the loop running.
            if (!sandbox.isFeatureSupported(JavaScriptSandbox.JS_FEATURE_ISOLATE_TERMINATION)) drop(sandbox)
            close()
            throw ScriptTimeout()
        } catch (error: ExecutionException) {
            when (val cause = error.cause) {
                is SandboxDeadException -> {
                    drop(sandbox)
                    throw ScriptGone()
                }
                is IsolateTerminatedException -> throw ScriptGone()
                else -> throw OnlineException(
                    ErrorCode.EXTRACTOR_OUTDATED, ErrorData(detail = Errors.describe(cause ?: error))
                )
            }
        } catch (_: IllegalStateException) {
            throw ScriptGone()
        }

        override fun close() = isolate.close()
    }

    private companion object {
        /** Only one sandbox may be connected at a time. */
        var shared: JavaScriptSandbox? = null
    }
}

/**
 * Runs public/plugin-runtime.js as docs/plugins/hospedeiro.md says: a trusted context that
 * reads packages and cleans answers, and one for the plugin, whose requests are made here.
 * All methods block and must run off the main thread.
 */
class PluginEngine(
    private val scripts: ScriptFactory,
    private val runtime: () -> String,
    private val http: AudioHttp,
    private val timeoutMs: Long = 180_000,
    private val network: ExecutorService = Executors.newCachedThreadPool()
) {
    private val lock = Any()
    private var trusted: ScriptContext? = null

    /** Guards [on] and [loaded], and is never held while a script runs. */
    private val state = Any()

    /** The activation that is on; see [PluginStore.active]. */
    private var on = 0

    /** Its context, by that activation. */
    private var loaded: Pair<Int, ScriptContext>? = null

    /** Held while a context is created, so there is only one. */
    private val creating = Any()
    private val calls = AtomicInteger()

    /** { manifest, code } of a package; INVALID_INPUT says what is wrong with it. */
    fun check(source: String): JSONObject = trusted("__openfy.check(${quote(source)})")

    /** Refuses a code that does not load or does not do what it declares. */
    fun verify(code: String, capabilities: List<String>) {
        var context: ScriptContext? = null
        try {
            val deadline = now() + timeoutMs
            context = scripts.create(left(deadline))
            load(context, code, deadline)
            val ready = context.evaluate("__openfy.ready()", left(deadline)).split(',')
            if (!ready.containsAll(capabilities)) invalid("O plugin não faz tudo o que declara em \"capabilities\".")
        } catch (error: OnlineException) {
            if (error.code == ErrorCode.EXTRACTOR_OUTDATED) invalid("O código do plugin não carrega.")
            throw error
        } catch (_: ScriptTimeout) {
            invalid("O código do plugin não carrega.")
        } catch (_: ScriptGone) {
            invalid("O código do plugin não carrega.")
        } finally {
            context?.close()
        }
    }

    /** Tells which plugin is on now; calls of any other end. */
    fun activate(turn: Int) {
        val old = synchronized(state) {
            on = turn
            loaded?.takeIf { it.first != turn }?.also { loaded = null }
        }
        old?.second?.close()
    }

    fun isOn(turn: Int): Boolean = synchronized(state) { on == turn }

    /** The cleaned answer of one call to the plugin. */
    fun call(
        plugin: InstalledPlugin,
        kind: String,
        args: JSONObject,
        isCancelled: () -> Boolean = { false }
    ): JSONObject {
        // One deadline for the whole call, also over a second try.
        val deadline = now() + timeoutMs
        var retried = false
        while (true) {
            var context: ScriptContext? = null
            try {
                context = contextOf(plugin, deadline)
                val value = run(context, plugin, kind, args, deadline, isCancelled)
                val input = JSONObject().put("kind", kind).put("value", value).put("input", args)
                val cleaned = trusted("__openfy.clean(${quote(input.toString())})", deadline)
                ensureOn(plugin)
                left(deadline)
                return cleaned
            } catch (_: ScriptTimeout) {
                context?.let(::discard)
                ensureOn(plugin)
                throw timeout()
            } catch (_: ScriptGone) {
                context?.let(::discard)
                ensureOn(plugin)
                if (retried) throw OnlineException(ErrorCode.UNKNOWN, ErrorData(detail = "plugin process died"))
                retried = true
            } catch (error: JSONException) {
                ensureOn(plugin)
                throw OnlineException(ErrorCode.EXTRACTOR_OUTDATED, ErrorData(detail = Errors.describe(error)), error)
            } catch (error: OnlineException) {
                ensureOn(plugin)
                throw error
            }
        }
    }

    private fun ensureOn(plugin: InstalledPlugin) {
        if (!isOn(plugin.turn)) throw changed()
    }

    private fun changed() = OnlineException(ErrorCode.NO_PLUGIN, ErrorData(detail = "plugin changed"))

    /** A late call never brings back the context of a plugin that is no longer on. */
    private fun contextOf(plugin: InstalledPlugin, deadline: Long): ScriptContext = synchronized(creating) {
        current(plugin) ?: create(plugin, deadline)
    }

    private fun current(plugin: InstalledPlugin): ScriptContext? = synchronized(state) {
        ensureOn(plugin)
        loaded?.takeIf { it.first == plugin.turn }?.second
    }

    private fun create(plugin: InstalledPlugin, deadline: Long): ScriptContext {
        val context = scripts.create(left(deadline))
        try {
            load(context, plugin.code, deadline)
            synchronized(state) {
                ensureOn(plugin)
                loaded = plugin.turn to context
            }
        } catch (error: Exception) {
            context.close()
            throw error
        }
        return context
    }

    private fun discard(context: ScriptContext) {
        synchronized(state) { if (loaded?.second === context) loaded = null }
        context.close()
    }

    private fun load(context: ScriptContext, code: String, deadline: Long) {
        context.evaluate(runtime(), left(deadline))
        // Ends in text, whatever the code ends with.
        context.evaluate("$code\n;''", left(deadline))
    }

    /** What remains of a deadline, for the next wait. */
    private fun left(deadline: Long): Long {
        val rest = deadline - now()
        if (rest <= 0) throw ScriptTimeout()
        return rest
    }

    private fun trusted(expression: String, deadline: Long = now() + timeoutMs): JSONObject {
        var retried = false
        while (true) {
            var context: ScriptContext? = null
            try {
                context = synchronized(lock) {
                    trusted ?: scripts.create(left(deadline)).also {
                        it.evaluate(runtime(), left(deadline))
                        trusted = it
                    }
                }
                val answer = JSONObject(context.evaluate(expression, left(deadline)))
                answer.optJSONObject("error")?.let { throw failure(it) }
                return answer.getJSONObject("value")
            } catch (_: ScriptTimeout) {
                forgetTrusted(context)
                throw timeout()
            } catch (_: ScriptGone) {
                forgetTrusted(context)
                if (retried) throw OnlineException(ErrorCode.UNKNOWN, ErrorData(detail = "plugin process died"))
                retried = true
            }
        }
    }

    private fun forgetTrusted(context: ScriptContext?): Unit = synchronized(lock) {
        if (context != null) {
            if (trusted === context) trusted = null
            context.close()
        }
    }

    /** start, then take and deliver until there is a result. */
    private fun run(
        context: ScriptContext,
        plugin: InstalledPlugin,
        kind: String,
        args: JSONObject,
        deadline: Long,
        isCancelled: () -> Boolean
    ): Any {
        val key = calls.incrementAndGet()
        val settings = JSONObject()
        plugin.settings.forEach { (name, value) -> settings.put(name, value) }
        val input = JSONObject().put("call", key).put("kind", kind).put("args", args).put("settings", settings)
        context.evaluate("__openfy.start(${quote(input.toString())})", left(deadline))

        var made = 0
        while (true) {
            ensureOn(plugin)
            if (isCancelled()) throw OnlineException(ErrorCode.CANCELLED)
            val step = JSONObject(context.evaluate("__openfy.take($key)", left(deadline)))
            val result = step.optJSONObject("result")
            if (result != null) {
                left(deadline)
                result.optJSONObject("error")?.let { throw failure(it) }
                return result.opt("value") ?: JSONObject.NULL
            }
            val requests = step.getJSONArray("requests")
            if (requests.length() == 0) {
                Thread.sleep(50)
                continue
            }
            made += requests.length()
            if (made > MAX_REQUESTS) throw ScriptTimeout()
            val answers = JSONArray()
            for (batch in (0 until requests.length()).map { requests.getJSONObject(it) }.chunked(PARALLEL)) {
                // Past the deadline no other request starts.
                if (now() >= deadline) throw ScriptTimeout()
                ensureOn(plugin)
                fetch(batch, plugin.hosts, deadline).forEach { answers.put(it) }
            }
            val delivery = JSONObject().put("call", key).put("answers", answers)
            context.evaluate("__openfy.deliver(${quote(delivery.toString())})", left(deadline))
        }
    }

    private fun fetch(requests: List<JSONObject>, hosts: List<String>, deadline: Long): List<JSONObject> {
        val running = requests.map { request ->
            val abort = Abort()
            abort to network.submit(Callable { answer(request, hosts, abort) })
        }
        var finished = false
        try {
            val answers = running.map { (_, future) ->
                future.get(maxOf(1L, deadline - now()), TimeUnit.MILLISECONDS)
            }
            finished = true
            return answers
        } catch (_: TimeoutException) {
            throw ScriptTimeout()
        } catch (error: ExecutionException) {
            throw Errors.map(error.cause ?: error)
        } finally {
            if (!finished) {
                running.forEach { (abort, future) ->
                    abort.cancel()?.invoke()
                    future.cancel(true)
                }
            }
        }
    }

    private fun answer(request: JSONObject, hosts: List<String>, abort: Abort): JSONObject {
        val answer = JSONObject().put("id", request.getInt("id"))
        fun refused(code: ErrorCode, detail: String) =
            answer.put("error", JSONObject().put("code", code.name).put("detail", detail))
        return try {
            val method = request.optString("method")
            if (method != "GET" && method != "POST") return refused(ErrorCode.INVALID_INPUT, "method not allowed")
            val body = if (request.isNull("body")) null else request.getString("body").toByteArray(Charsets.UTF_8)
            if (body != null && body.size > MAX_BODY) return refused(ErrorCode.INVALID_INPUT, "body too large")
            val given = request.optJSONObject("headers") ?: JSONObject()
            val headers = PluginHttp.headers(given.keys().asSequence().associateWith { given.opt(it) })
            val response = PluginHttp.fetch(
                http, method, request.getString("url"), headers, body, abort, MAX_RESPONSE
            ) { PluginHttp.allowed(it, hosts) }
            val received = JSONObject()
            response.headers.forEach { (name, value) -> received.put(name, value) }
            answer.put(
                "response",
                JSONObject().put("status", response.status).put("url", response.url)
                    .put("headers", received).put("text", String(response.body, Charsets.UTF_8))
            )
        } catch (error: OnlineException) {
            refused(error.code, error.data.detail.orEmpty())
        } catch (error: Exception) {
            val code = Errors.map(error).code
            refused(if (code == ErrorCode.OFFLINE) code else ErrorCode.INTERRUPTED, Errors.describe(error))
        }
    }

    /** What JavaScript says went wrong; any other code is the app's to say. */
    private fun failure(error: JSONObject): OnlineException {
        val code = SCRIPT_CODES.find { it.name == error.optString("code") } ?: ErrorCode.EXTRACTOR_OUTDATED
        return OnlineException(code, ErrorData(detail = error.optString("detail")))
    }

    private fun timeout() = OnlineException(ErrorCode.INTERRUPTED, ErrorData(detail = "plugin timeout"))

    private fun invalid(detail: String): Nothing = Validation.invalid(detail)

    private fun now() = System.nanoTime() / 1_000_000

    /** A JSON literal is a JavaScript one, except for these two line breaks. */
    private fun quote(text: String): String =
        JSONObject.quote(text).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")

    private companion object {
        const val PARALLEL = 8
        const val MAX_REQUESTS = 400
        const val MAX_BODY = 1 shl 20
        const val MAX_RESPONSE = 16 shl 20
        val SCRIPT_CODES = listOf(
            ErrorCode.OFFLINE, ErrorCode.UNAVAILABLE, ErrorCode.RATE_LIMITED, ErrorCode.EXTRACTOR_OUTDATED,
            ErrorCode.INTERRUPTED, ErrorCode.INVALID_INPUT, ErrorCode.UNSUPPORTED_FORMAT
        )
    }
}
