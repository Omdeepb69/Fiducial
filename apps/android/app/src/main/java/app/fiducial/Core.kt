package app.fiducial

import android.app.Application
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject

sealed interface Screen {
    data object Boards : Screen
    data object Parts : Screen
    data object Research : Screen
    data object Bench : Screen
    data object Settings : Screen
    data object Connect : Screen
    data class Project(val id: String, val tab: String = "circuit") : Screen
    data class Part(val id: String) : Screen
    data class Report(val id: String) : Screen
}
data class Line(val text: String, val sent: Boolean)
class Step(val name: String) { var ok by mutableStateOf<Boolean?>(null) }
class Run(val id: String, val project: String) { val steps = mutableStateListOf<Step>(); var agent by mutableStateOf(""); var text by mutableStateOf(""); var done by mutableStateOf(false) }

/** One place for what the whole app knows. Screens read it, the live connection keeps it fresh. */
object Core {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    /** Where the screens read from: this phone, or the computer it is paired with. */
    var api by mutableStateOf<Api?>(null); private set
    var pc by mutableStateOf<Remote?>(null); private set
    val here get() = api is Local
    var engine: Engine? = null; private set; private var phone: Local? = null; var syncing by mutableStateOf(false); private set
    /** How far the running job is, for example 2 of 6. */
    var step by mutableStateOf<Pair<Int, Int>?>(null)
    private var linked by mutableStateOf(false); val online get() = if (here) engine?.state == Engine.State.Ready else linked
    var notice by mutableStateOf<String?>(null)
    val stack = mutableStateListOf<Screen>(Screen.Boards)
    /** Goes up whenever a project, comment or proposal changes on the other side. */
    var tick by mutableStateOf(0); var research by mutableStateOf(0)
    val serial = mutableStateListOf<Line>(); var port by mutableStateOf<String?>(null)
    var build by mutableStateOf(""); val jobs = mutableStateListOf<String>(); var run by mutableStateOf<Run?>(null)
    private var vault: Vault? = null; private var socket: WebSocket? = null; private var retry: Job? = null; private var app: Context? = null; private var watching: String? = null; var visible = false

    fun start(c: Context) { app = c.applicationContext; engine = Engine(c.applicationContext, ::heard); phone = Local(engine!!); vault = Vault(c.applicationContext).also { v -> pc = v.load()?.let { Api(it) }; api = pc?.takeIf { v.away } ?: phone } }
    fun connect(l: Link, keep: Boolean = true) { if (keep) runCatching { vault?.save(l) }.onFailure { notice = "This phone could not store the connection safely, so you will have to pair again after closing the app." }; pc = Api(l); show(true); app?.let { AlertJob.plan(it) } }
    /** Turns the screens to the computer or back to this phone. */
    fun show(away: Boolean) { socket?.cancel(); socket = null; retry?.cancel(); linked = false; serial.clear(); port = null; jobs.clear(); step = null; run = null; vault?.away = away; api = if (away) pc ?: phone else phone; top(Screen.Boards); live() }
    fun sync() { val c = app ?: return; val there = pc ?: return; val mine = phone ?: return; if (syncing) return; syncing = true; scope.launch { try { notice = Sync(c, mine, there, "${Build.MANUFACTURER} ${Build.MODEL}".trim()).run().trim() } catch (e: ApiError) { if (e.status == 401) forget("This phone was removed on the computer. Pair it again to sync.") else notice = e.message } finally { syncing = false; tick++ } } }
    fun forget(why: String? = null) { vault?.clear(); pc = null; app?.let { AlertJob.cancel(it) }; if (!here) show(false); if (why != null) notice = why }
    fun go(s: Screen) { if (stack.lastOrNull() != s) stack.add(s) }
    fun top(s: Screen) { stack.clear(); stack.add(s) }
    fun back(): Boolean { if (stack.size < 2) return false; stack.removeAt(stack.size - 1); return true }
    /** The revisions to go back or forward to, for the project that is open. */
    val undo = mutableStateListOf<Int>(); val redo = mutableStateListOf<Int>(); private var last: String? = null
    /** Runs something that changes a board, and remembers how to take it back. */
    fun edit(rev: Int, said: String = "", done: (Boolean) -> Unit = {}, f: suspend (Api) -> Unit) { var ok = false; act({ done(ok) }) { a -> f(a); ok = true; undo.add(rev); redo.clear(); tick++; if (said.isNotEmpty()) notice = said } }
    fun turnBack(id: String, rev: Int, forward: Boolean = false) = act { a -> val from = if (forward) redo else undo; val to = from.lastOrNull() ?: return@act; a.post("/projects/$id/revert", JSONObject().put("rev", to)); from.removeAt(from.size - 1); (if (forward) undo else redo).add(rev); tick++ }
    fun watch(project: String?) { if (project != null && project != last) { undo.clear(); redo.clear(); last = project }; watching = project; socket?.send(JSONObject().put("project", project).toString()) }
    /** Runs an action and says what went wrong, if anything did. */
    fun act(done: () -> Unit = {}, f: suspend (Api) -> Unit) = scope.launch { val a = api ?: return@launch; try { f(a) } catch (e: ApiError) { fail(e) } finally { done() } }
    fun fail(e: ApiError) { if (e.status == 401 && !here) forget("This phone was removed on the computer. Pair it again to continue. Boards on this phone are not affected.") else notice = e.message }

    fun live() {
        if (here) { if (engine?.state == Engine.State.Off) engine?.start(); return }; val a = api as? Remote ?: return; socket?.cancel()
        socket = a.http.newWebSocket(a.live(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) { scope.launch { linked = true; tick++; watching?.let { watch(it) } } }
            override fun onMessage(webSocket: WebSocket, text: String) { scope.launch { runCatching { heard(JSONObject(text)) } } }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = lost(webSocket)
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = lost(webSocket)
        })
    }
    private fun lost(w: WebSocket) { scope.launch { if (w !== socket) return@launch; linked = false; retry?.cancel(); retry = scope.launch { delay(4000); if (visible && api != null) live() } } }
    fun pause() { visible = false; retry?.cancel(); socket?.close(1000, null); socket = null; linked = false }

    private fun heard(m: JSONObject) {
        when (m.getString("type")) {
            "project" -> tick++
            "research", "alerts" -> { research++; if (m.optInt("count") > 0) notice = "New results for something you watch" }
            "job" -> { val t = m.optString("title"); if (m.optString("state") == "running") { if (t !in jobs) jobs.add(t); step = m.optJSONObject("progress")?.let { it.optInt("done") to it.optInt("total") } } else { jobs.remove(t); step = null } }
            "build" -> build = (build + m.optString("text")).takeLast(30000)
            "serial" -> { m.items("lines").forEach { serial.add(Line(it.optString("text"), it.optString("dir") == "out")) }; while (serial.size > 1000) serial.removeAt(0); m.optJSONObject("state")?.let { port = if (it.optBoolean("open")) it.optString("path") else null } }
            "agent" -> { val r = run?.takeIf { it.id == m.optString("run") } ?: Run(m.optString("run"), m.optString("project")).also { run = it }
                when (m.optString("event")) { "start" -> { r.agent = m.optString("agent"); r.text = "" }; "text" -> r.text += m.optString("text"); "tool" -> { r.steps.add(Step(m.optString("name"))); r.text = "" }; "tool_done" -> r.steps.lastOrNull()?.ok = m.optBoolean("ok"); "error" -> { r.text = m.optString("message"); r.done = true }; "done" -> { r.text = m.optString("text"); if (m.text("proposal").isNotEmpty()) notice = "Changes are ready for you to review" }; "end" -> { r.done = true; tick++ } } }
        }
    }
}

class FiducialApp : Application() { override fun onCreate() { super.onCreate(); Core.start(this) } }

/** Looks for waiting approvals and research alerts a few times an hour, also when the app is closed. */
class AlertJob : JobService() {
    private var work: Job? = null
    override fun onStartJob(p: JobParameters): Boolean {
        val api = Core.pc ?: return false
        work = Core.scope.launch {
            try {
                val prefs = getSharedPreferences("seen", MODE_PRIVATE); val seen = prefs.getStringSet("ids", emptySet()).orEmpty(); val now = HashSet<String>()
                api.list("/inbox").objects().forEach { q -> val id = q.getString("id"); now.add(id); if (id !in seen) tell(this@AlertJob, id.hashCode(), "Changes to review", "${q.text("projectName")}: ${q.text("title")}") }
                val fresh = api.get("/research").items("alerts").filter { it.optInt("read") == 0 }.onEach { now.add(it.getString("id")) }.filter { it.getString("id") !in seen }
                if (fresh.isNotEmpty()) tell(this@AlertJob, 1, if (fresh.size == 1) "1 new research result" else "${fresh.size} new research results", fresh.first().text("title"))
                prefs.edit().putStringSet("ids", now).apply()
            } catch (_: ApiError) { /* the computer is off or out of reach, which is normal */ }
            jobFinished(p, false)
        }
        return true
    }
    override fun onStopJob(p: JobParameters): Boolean { work?.cancel(); return true }
    companion object {
        fun plan(c: Context) { c.getSystemService(JobScheduler::class.java).schedule(JobInfo.Builder(7, ComponentName(c, AlertJob::class.java)).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(20 * 60_000L).build()) }
        fun cancel(c: Context) = c.getSystemService(JobScheduler::class.java).cancel(7)
        fun tell(c: Context, id: Int, title: String, body: String) {
            val m = c.getSystemService(NotificationManager::class.java); m.createNotificationChannel(NotificationChannel("alerts", "Reviews and research", NotificationManager.IMPORTANCE_DEFAULT))
            if (Build.VERSION.SDK_INT >= 33 && !m.areNotificationsEnabled()) return
            m.notify(id, Notification.Builder(c, "alerts").setSmallIcon(R.drawable.mark_mono).setContentTitle(title).setContentText(body).setStyle(Notification.BigTextStyle().bigText(body)).setAutoCancel(true).setContentIntent(PendingIntent.getActivity(c, 0, Intent(c, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)).build())
        }
    }
}
