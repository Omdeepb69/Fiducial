package app.fiducial

import android.annotation.SuppressLint
import android.content.Context
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.sqlite.SQLITE_DATA_BLOB
import androidx.sqlite.SQLITE_DATA_FLOAT
import androidx.sqlite.SQLITE_DATA_INTEGER
import androidx.sqlite.SQLITE_DATA_NULL
import androidx.sqlite.SQLiteConnection
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.sqlite.driver.bundled.SQLITE_OPEN_READONLY
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Runs the engine on the phone. It is the same program the computer runs, built by packages/phone, and it lives in a web view that is never shown.
 * This class gives it what a web page does not have: a database, the phone's key store and free access to the network.
 */
class Engine(private val app: Context, private val heard: (JSONObject) -> Unit) {
    sealed interface State { data object Off : State; data object Starting : State; data object Ready : State; data class Failed(val why: String) : State }
    var state by mutableStateOf<State>(State.Off); private set
    private class Ask(val json: String, val answer: CompletableDeferred<Any> = CompletableDeferred())
    private val asks = ConcurrentHashMap<Int, Ask>(); private val last = AtomicInteger(); private var web: WebView? = null; private var up = CompletableDeferred<Unit>(); private var guard: Job? = null
    private val dbs = ConcurrentHashMap<String, SQLiteConnection>(); private val nets = ConcurrentHashMap<Int, Net>(); private val http by lazy { OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS).readTimeout(300, TimeUnit.SECONDS).build() }
    private val library get() = File(app.noBackupFilesDir, "library-${BuildConfig.VERSION_CODE}.sqlite")

    /** Call on the main thread. Does nothing when the engine is up or on its way. */
    fun start() {
        if (state == State.Starting || state == State.Ready) return
        state = State.Starting; if (up.isCompleted) up = CompletableDeferred()
        Core.scope.launch {
            try { withContext(Dispatchers.IO) { unpack() }; open() }
            catch (e: IOException) { fail(if (app.noBackupFilesDir.usableSpace < 80_000_000L) "The parts library needs 80 MB of free space. Free some and try again." else "The parts library could not be unpacked: ${e.message}") }
            catch (e: Exception) { fail("Android System WebView is missing or switched off. Turn it on in the phone's app settings.") }
        }
    }
    /** The library travels compressed inside the app. SQLite needs it as a plain file. */
    private fun unpack() { val f = library; if (f.exists()) return; val part = File(f.path + ".part"); app.assets.open("library.sqlite").use { from -> part.outputStream().use { from.copyTo(it, 1 shl 16) } }; if (!part.renameTo(f)) throw IOException("it could not be saved"); app.noBackupFilesDir.listFiles { x -> x.name.startsWith("library-") && x.name != f.name }?.forEach { it.delete() } }

    @SuppressLint("SetJavaScriptEnabled")
    private fun open() {
        val w = WebView(app); web = w; w.settings.apply { javaScriptEnabled = true; allowFileAccess = false; allowContentAccess = false; setGeolocationEnabled(false) }
        w.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false); w.addJavascriptInterface(Bridge(), "phone"); w.webViewClient = Client(); w.loadUrl(HOME)
        guard = Core.scope.launch { delay(90_000); fail("The engine did not start. Close other apps and try again.") }
    }
    private fun fail(why: String) { guard?.cancel(); close(); state = State.Failed(why); up.completeExceptionally(ApiError(0, why)) }
    private fun close() { web?.destroy(); web = null; nets.values.forEach { it.call?.cancel() }; nets.clear(); val gone = asks.values.toList(); asks.clear(); gone.forEach { it.answer.completeExceptionally(ApiError(0, "The phone ran out of memory and stopped this. Close other apps and try again.")) } }

    /** The same requests the computer answers. The result is a JSON object, a JSON list or a [Download]. */
    suspend fun ask(method: String, path: String, body: JSONObject?): Any {
        withContext(Dispatchers.Main.immediate) { if (state == State.Off) start(); (state as? State.Failed)?.let { throw ApiError(0, it.why) } }; up.await()
        val id = last.incrementAndGet(); val a = Ask(JSONObject().put("method", method).put("path", path).apply { if (method != "GET") put("body", body ?: JSONObject()) }.toString()); asks[id] = a
        try { withContext(Dispatchers.Main.immediate) { js("fiducial.call($id)") }; return a.answer.await() } finally { asks.remove(id) }
    }
    private fun js(s: String) { web?.evaluateJavascript(s, null) }

    private inner class Client : WebViewClient() {
        /** Only the app's own files exist for this page. Everything else is answered with nothing. */
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
            val name = request.url.path.orEmpty().removePrefix("/").ifEmpty { "index.html" }; val type = when (name.substringAfterLast('.')) { "html" -> "text/html"; "js" -> "text/javascript"; "wasm" -> "application/wasm"; else -> null }
            val body = if (request.url.toString().startsWith(HOME) && type != null && Regex("[\\w.-]+").matches(name)) runCatching { app.assets.open("engine/$name") }.getOrNull() else null
            if (body == null) return WebResourceResponse("text/plain", "utf-8", 404, "Not found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
            return WebResourceResponse(type, if (type == "application/wasm") null else "utf-8", 200, "OK", mapOf("Content-Security-Policy" to "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'; connect-src 'self' data:; worker-src 'self'", "X-Content-Type-Options" to "nosniff"), body)
        }
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean { val was = state; if (view === web) { fail("The phone ran out of memory. Close other apps and try again."); if (was == State.Ready) start() }; return true }
    }

    private class Net { var call: Call? = null; private var parts = JSONArray(); @Volatile var over = false
        /** True when nobody has been told about waiting parts yet. */
        @Synchronized fun add(p: JSONObject): Boolean { parts.put(p); return parts.length() == 1 }
        @Synchronized fun take(): String = parts.toString().also { parts = JSONArray() } }
    private fun arrived(id: Int, n: Net, p: JSONObject) { if (n.add(p)) Core.scope.launch { js("fiducial.arrived($id)") } }

    private fun db(name: String): SQLiteConnection = dbs.getOrPut(name) { if (name == "library") BundledSQLiteDriver().open(library.path, SQLITE_OPEN_READONLY) else BundledSQLiteDriver().open(File(app.filesDir, "data.db").path) }

    /** Called by the engine, on a thread of its own. The matching list is packages/phone/src/native.ts. */
    @Suppress("unused") private inner class Bridge {
        @JavascriptInterface fun ready() { Core.scope.launch { guard?.cancel(); state = State.Ready; up.complete(Unit) } }
        @JavascriptInterface fun failed(message: String) { Core.scope.launch { if (state == State.Starting) fail(message) } }
        @JavascriptInterface fun sql(name: String, sql: String, args: String): String = try { db(name).prepare(sql).use { s ->
            val a = JSONArray(args); for (i in 0 until a.length()) when (val v = a.get(i)) { JSONObject.NULL -> s.bindNull(i + 1); is String -> s.bindText(i + 1, v); is Int -> s.bindLong(i + 1, v.toLong()); is Long -> s.bindLong(i + 1, v); is Number -> s.bindDouble(i + 1, v.toDouble()); is Boolean -> s.bindLong(i + 1, if (v) 1 else 0); else -> s.bindBlob(i + 1, Base64.decode((v as JSONObject).getString("b"), Base64.NO_WRAP)) }
            val n = s.getColumnCount(); val o = StringBuilder("{\"c\":[").append((0 until n).joinToString(",") { JSONObject.quote(s.getColumnName(it)) }).append("],\"r\":["); var first = true
            while (s.step()) { if (!first) o.append(','); first = false; o.append('['); for (i in 0 until n) { if (i > 0) o.append(','); when (s.getColumnType(i)) { SQLITE_DATA_NULL -> o.append("null"); SQLITE_DATA_INTEGER -> o.append(s.getLong(i)); SQLITE_DATA_FLOAT -> o.append(s.getDouble(i)); SQLITE_DATA_BLOB -> o.append("{\"b\":\"").append(Base64.encodeToString(s.getBlob(i), Base64.NO_WRAP)).append("\"}"); else -> o.append(JSONObject.quote(s.getText(i))) } }; o.append(']') }
            o.append("]}").toString() } } catch (e: Throwable) { JSONObject().put("e", e.message ?: e.toString()).toString() }
        @JavascriptInterface fun seal(s: String): String = Safe.seal(s)
        @JavascriptInterface fun open(s: String): String = Safe.open(s)
        private fun cached(name: String) = File(File(app.cacheDir, "models").apply { mkdirs() }, name.replace(Regex("[^\\w.-]"), "_"))
        @JavascriptInterface fun read(name: String): String = cached(name).let { if (it.exists()) Base64.encodeToString(it.readBytes(), Base64.NO_WRAP) else "" }
        @JavascriptInterface fun write(name: String, base64: String) { runCatching { cached(name).writeBytes(Base64.decode(base64, Base64.NO_WRAP)) } }
        @JavascriptInterface fun take(id: Int): String = asks[id]?.json ?: "{\"method\":\"GET\",\"path\":\"/none\"}"
        @JavascriptInterface fun reply(id: Int, status: Int, json: String) { val a = asks[id] ?: return; if (status == 200) a.answer.complete(json) else a.answer.completeExceptionally(ApiError(status, runCatching { JSONObject(json).getString("error") }.getOrDefault("That did not work"))) }
        @JavascriptInterface fun file(id: Int, name: String, type: String, base64: String) { asks[id]?.answer?.complete(Download(name, type, Base64.decode(base64, Base64.NO_WRAP))) }
        @JavascriptInterface fun event(json: String) { val m = JSONObject(json); Core.scope.launch { heard(m) } }
        @JavascriptInterface fun net(id: Int): String { val n = nets[id] ?: return "[]"; return n.take().also { if (n.over) nets.remove(id) } }
        @JavascriptInterface fun abort(id: Int) { nets.remove(id)?.call?.cancel() }
        @JavascriptInterface fun fetch(id: Int, json: String) {
            val n = Net(); nets[id] = n
            try { val q = JSONObject(json); val body = if (q.has("body")) Base64.decode(q.getString("body"), Base64.NO_WRAP).toRequestBody() else null; val r = Request.Builder().url(q.getString("url")).method(q.getString("method"), body); val h = q.getJSONArray("headers"); for (i in 0 until h.length()) { val p = h.getJSONArray(i); if (!p.getString(0).equals("accept-encoding", true)) r.header(p.getString(0), p.getString(1)) }
                n.call = http.newCall(r.build()).also { it.enqueue(object : Callback {
                    override fun onFailure(call: Call, e: IOException) { n.over = true; arrived(id, n, JSONObject().put("error", e.message ?: "The network did not answer")) }
                    override fun onResponse(call: Call, response: Response) { try { response.use { a -> arrived(id, n, JSONObject().put("status", a.code).put("text", a.message).put("url", a.request.url.toString()).put("headers", JSONArray(a.headers.map { (k, v) -> JSONArray(listOf(k, v)) }))); val from = a.body!!.byteStream(); val b = ByteArray(1 shl 16); while (true) { val k = from.read(b); if (k < 0) break; arrived(id, n, JSONObject().put("data", Base64.encodeToString(b, 0, k, Base64.NO_WRAP))) } }; n.over = true; arrived(id, n, JSONObject().put("end", true)) } catch (e: IOException) { n.over = true; arrived(id, n, JSONObject().put("error", e.message ?: "The connection was lost")) } }
                }) }
            } catch (e: IllegalArgumentException) { n.over = true; arrived(id, n, JSONObject().put("error", e.message ?: "That address cannot be used")) }
        }
    }
    companion object { /** A name that no real server can have. */ const val HOME = "https://fiducial.invalid/" }
}

/** The boards that live on this phone. */
class Local(private val engine: Engine) : Api {
    override val link = Link("", "", null, "This phone", setOf("read", "approve", "edit", "admin"))
    override suspend fun send(method: String, path: String, body: JSONObject?): Any = withContext(Dispatchers.Default) { when (val r = engine.ask(method, path, body)) { is String -> JSONTokener(r).nextValue(); else -> r } }
    override suspend fun file(path: String) = send("GET", path, null) as Download
}
