package app.fiducial

import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.view.View
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w393dp-h852dp-xhdpi")
class AppTest {
    @Test fun `codes are read however they are typed`() { assertEquals("ABCDEFGH2345", cleanCode(" abcd-efgh 2345")); assertEquals("OI is never used in a code", "", cleanCode("01OI")) }
    /** The expected value was computed with Node, which is what the computer runs. */
    @Test fun `the proof matches the one the computer calculates`() = assertEquals("ab4012126034c630b77f0ea74dc50e666005d63709f6890c75e622f70d1ef463", hmac("ABCDEFGH2345", "phone:00ff:abcd"))
    @Test fun `a link survives being saved`() { val l = Link("https://10.0.0.2:7443", "t", "ab", "Desk", setOf("read", "edit")); assertEquals(l, Link.of(l.json())); assertFalse(l.may("hardware")) }
    @Test fun `a drawing keeps its nets and tap targets`() { val s = Scene(JSONObject("""{"box":{"x1":0,"y1":0,"x2":10,"y2":10},"prims":[{"k":"line","role":"track:F.Cu","pts":[0,0,5,5],"w":0.2,"net":"a"},{"k":"circle","role":"via","x":5,"y":5,"r":0.3,"net":"a","fill":true},{"k":"text","role":"silk:F","x":1,"y":1,"s":"R1","size":1}],"hits":[{"id":"r","ref":"R1","x1":1,"y1":1,"x2":2,"y2":2}]}""")); assertEquals(2, s.layers.size); assertTrue(s.layers.values.all { "a" in it.byNet }); assertEquals("R1", s.words[0].s); assertEquals("R1", s.hits[0].ref) }

    @Test fun `sync moves only what changed and never sends a deleted board back`() {
        val seen = mapOf("same" to Seen(3, 7), "mine" to Seen(3, 7), "theirs" to Seen(3, 7), "both" to Seen(3, 7), "gone here" to Seen(1, 1), "gone there" to Seen(1, 1))
        assertEquals(mapOf("mine" to Move.Push, "theirs" to Move.Pull, "both" to Move.Both, "new here" to Move.Push, "new there" to Move.Pull, "unknown" to Move.Both), plan(mapOf("same" to 3, "mine" to 4, "theirs" to 3, "both" to 5, "gone there" to 2, "new here" to 1, "unknown" to 1), mapOf("same" to 7, "mine" to 7, "theirs" to 8, "both" to 9, "gone here" to 2, "new there" to 1, "unknown" to 4), seen))
    }
    @Test fun `two copies are compared by content`() { val a = JSONObject("{\"x\":1,\"y\":[1,{\"z\":null}]}"); assertTrue(same(a, JSONObject("{\"y\":[1.0,{\"z\":null}],\"x\":1.0}"))); assertFalse(same(a, JSONObject("{\"x\":1,\"y\":[1,{\"z\":0}]}"))) }

    private fun settle(ms: Long = 1500) { val end = System.currentTimeMillis() + ms; while (System.currentTimeMillis() < end) { shadowOf(Looper.getMainLooper()).idleFor(16, TimeUnit.MILLISECONDS); Thread.sleep(8) } }
    private fun shot(v: View, name: String, dir: File) { val b = Bitmap.createBitmap(v.width, v.height, Bitmap.Config.ARGB_8888); v.draw(Canvas(b)); File(dir, "$name.png").outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) } }
    private fun <T> net(f: suspend () -> T): T = runBlocking(Dispatchers.IO) { withTimeout(20000) { f() } }

    /** Runs only when tests/android.mjs has started a real server and passed its port and a pairing code. */
    @Test fun `pairs with a real computer and shows every screen`() {
        val port = System.getProperty("fiducial.port"); assumeTrue(port != null); val where = "127.0.0.1:$port"; val code = System.getProperty("fiducial.code")!!; val dir = File(System.getProperty("fiducial.shots")!!).apply { mkdirs() }
        try { net { Api.pair(where, "AAAA-AAAA-AAAA", "Test phone") }; fail("a wrong code was accepted") } catch (_: ApiError) { }
        val link = net { Api.pair(where, code, "Test phone") }; assertEquals(64, link.fingerprint!!.length); assertTrue(link.may("approve"))
        try { net { Api(link.copy(fingerprint = "0".repeat(64))).get("/projects") }; fail("another certificate was accepted") } catch (e: ApiError) { assertTrue(e.message!!, "not the computer" in e.message!!) }
        val api = Api(link); val boards = net { api.list("/projects") }.objects(); assertTrue(boards.isNotEmpty()); val id = boards.first { "ESP32" in it.getString("name") }.getString("id"); val review = net { api.list("/inbox") }.objects().first()
        val solid = net { val p = api.get("/projects/$id").getJSONObject("project"); assemble(p, api.get("/projects/$id/models"), Scene(api.get("/projects/$id/scene/board")), Ink(Light, android.graphics.Typeface.DEFAULT, android.graphics.Typeface.MONOSPACE)) }; assertTrue("${solid.solid.n / 30} triangles", solid.solid.n > 30 * 5000); assertTrue(solid.estimated in 1..5)
        // There is no graphics chip here, so tests/android.mjs draws the same triangles with the same shaders in a browser.
        for ((n, m) in listOf("solid" to solid.solid, "clear" to solid.clear)) { val b = java.nio.ByteBuffer.allocate(m.n * 4).order(java.nio.ByteOrder.LITTLE_ENDIAN); b.asFloatBuffer().put(m.buffer()); File(dir, "$n.bin").writeBytes(b.array()) }; File(dir, "face.png").outputStream().use { solid.face.compress(Bitmap.CompressFormat.PNG, 100, it) }
        File(dir, "solid.json").writeText(JSONObject().put("w", solid.w).put("h", solid.h).put("m", org.json.JSONArray(camera(solid.w, solid.h, 1f, -0.5f, 0.85f, 1f).map { it.toDouble() })).put("pv", PART_V).put("pf", PART_F).put("fv", FACE_V).put("ff", FACE_F).toString())

        val a = Robolectric.buildActivity(ComponentActivity::class.java).setup().get(); Core.top(Screen.Connect); a.setContent { Theme(false) { Shell() } }; settle(300); val v = a.window.decorView; shot(v, "connect", dir)
        Core.visible = true; Core.connect(link, keep = false); settle(2500); assertTrue("live connection", Core.online); shot(v, "boards", dir)
        val project = review.getString("project")
        for (tab in listOf("circuit", "board", "test", "code", "order", "ask", "talk", "add", "brief")) { Core.top(Screen.Project(id, tab)); settle(if (tab == "test") 3000 else 1600); shot(v, tab, dir) }
        // Touch the biggest part of the board, with the finger, and expect its pins.
        Core.top(Screen.Project(id, "board")); settle(); val sc = net { Scene(api.get("/projects/$id/scene/board")) }; val hit = sc.hits.maxBy { it.box.width() * it.box.height() }; val top = HEAD * 2f; val h = v.height - top - FOOT * 2f; val k = fit(sc.box, v.width.toFloat(), h, 88f); val x = v.width / 2 + (hit.box.centerX() - sc.box.centerX()) * k; val y = top + h / 2 + (hit.box.centerY() - sc.box.centerY()) * k
        val t = android.os.SystemClock.uptimeMillis(); v.dispatchTouchEvent(android.view.MotionEvent.obtain(t, t, android.view.MotionEvent.ACTION_DOWN, x, y, 0)); settle(60); v.dispatchTouchEvent(android.view.MotionEvent.obtain(t, t + 60, android.view.MotionEvent.ACTION_UP, x, y, 0)); settle(); shot(v, "touched", dir)
        // Then carry it 5 mm to the right, and expect the computer to know.
        val was = net { api.get("/projects/$id") }.getJSONObject("project").getJSONObject("components").getJSONObject(hit.id).getJSONObject("board").getDouble("x"); val s0 = android.os.SystemClock.uptimeMillis(); v.dispatchTouchEvent(android.view.MotionEvent.obtain(s0, s0, android.view.MotionEvent.ACTION_DOWN, x, y, 0)); settle(40)
        for (i in 1..10) { v.dispatchTouchEvent(android.view.MotionEvent.obtain(s0, s0 + i * 20, android.view.MotionEvent.ACTION_MOVE, x + 5 * k * i / 10, y, 0)); settle(20) }; shot(v, "carried", dir); v.dispatchTouchEvent(android.view.MotionEvent.obtain(s0, s0 + 260, android.view.MotionEvent.ACTION_UP, x + 5 * k, y, 0)); settle(2000); shot(v, "moved", dir)
        assertEquals(was + 5, net { api.get("/projects/$id") }.getJSONObject("project").getJSONObject("components").getJSONObject(hit.id).getJSONObject("board").getDouble("x"), 0.11); assertEquals(1, Core.undo.size)
        Core.turnBack(id, net { api.get("/projects/$id") }.getJSONObject("project").getInt("rev")); settle(2500); assertEquals("undone", was, net { api.get("/projects/$id") }.getJSONObject("project").getJSONObject("components").getJSONObject(hit.id).getJSONObject("board").getDouble("x"), 0.001); assertEquals(1, Core.redo.size)
        Core.top(Screen.Project(id, "compare")); settle(15000); shot(v, "compare", dir); Core.top(Screen.Project(project, "board")); settle(2000); shot(v, "tape", dir)
        Core.top(Screen.Project(project, "review")); settle(); shot(v, "review", dir)
        Core.top(Screen.Part("Sensor_Humidity:SHT4x")); settle(); shot(v, "part", dir)
        a.setContent { Theme(true) { Shell() } }; for ((n, s) in listOf("board-dark" to Screen.Project(id, "board"), "circuit-dark" to Screen.Project(id, "circuit"), "parts" to Screen.Parts, "research" to Screen.Research, "bench" to Screen.Bench, "settings" to Screen.Settings, "boards-dark" to Screen.Boards)) { Core.top(s); settle(1200); shot(v, n, dir) }
        assertEquals(null, Core.notice)
        val before = net { api.get("/projects/$project") }.getJSONObject("project").getInt("rev"); net { api.post("/proposals/${review.getString("id")}/decide", JSONObject().put("approve", true)) }; assertEquals(before + 1, net { api.get("/projects/$project") }.getJSONObject("project").getInt("rev"))
        Core.pause()
    }
}
