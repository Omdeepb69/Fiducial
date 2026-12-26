package app.fiducial

import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.content.res.ResourcesCompat
import org.json.JSONObject
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

data class Hit(val id: String, val ref: String, val box: RectF)
class Word(val s: String, val x: Float, val y: Float, val size: Float, val align: Paint.Align, val role: String, val net: String?)
class Layer(val role: String, val side: String, val width: Float, val fill: Boolean) { val path = Path(); val byNet = HashMap<String, Path>() }

/** The same drawing instructions the desktop uses, gathered into a few large paths so a phone can redraw them at every frame. */
class Scene(o: JSONObject) {
    val box = o.getJSONObject("box").run { RectF(getDouble("x1").toFloat(), getDouble("y1").toFloat(), getDouble("x2").toFloat(), getDouble("y2").toFloat()) }
    val layers = LinkedHashMap<String, Layer>(); val words = ArrayList<Word>()
    val hits = o.items("hits").map { h -> Hit(h.getString("id"), h.getString("ref"), RectF(h.getDouble("x1").toFloat(), h.getDouble("y1").toFloat(), h.getDouble("x2").toFloat(), h.getDouble("y2").toFloat())) }
    init {
        val a = o.getJSONArray("prims")
        for (i in 0 until a.length()) { val q = a.getJSONObject(i); val r = q.getString("role").split(":"); val k = q.getString("k"); val net = q.text("net").ifEmpty { null }
            if (k == "text") { words.add(Word(q.getString("s"), q.getDouble("x").toFloat(), q.getDouble("y").toFloat(), q.getDouble("size").toFloat(), when (q.optString("align")) { "left" -> Paint.Align.LEFT; "right" -> Paint.Align.RIGHT; else -> Paint.Align.CENTER }, q.getString("role"), net)); continue }
            val w = q.optDouble("w", 0.0).toFloat(); val fill = k == "poly" || q.optBoolean("fill"); val l = layers.getOrPut("${q.getString("role")}|$w|$fill|$k") { Layer(r[0], r.getOrElse(1) { "" }, w, fill) }
            val add = { p: Path -> if (k == "circle") p.addCircle(q.getDouble("x").toFloat(), q.getDouble("y").toFloat(), q.getDouble("r").toFloat(), Path.Direction.CW) else { val t = q.getJSONArray("pts"); p.moveTo(t.getDouble(0).toFloat(), t.getDouble(1).toFloat()); var j = 2; while (j < t.length()) { p.lineTo(t.getDouble(j).toFloat(), t.getDouble(j + 1).toFloat()); j += 2 } } }
            add(l.path); if (net != null) add(l.byNet.getOrPut(net) { Path() }) }
    }
}

enum class Look { Schematic, Copper, Real }
class Ink(val c: Colors, val text: Typeface, val mono: Typeface)

fun android.graphics.Canvas.scene(s: Scene, ink: Ink, look: Look, k: Float, net: String? = null, side: String = "F") {
    val c = ink.c; val p = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG or Paint.LINEAR_TEXT_FLAG).apply { strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }; val px = 1 / k
    val copper = { l: String -> (if (l == "F.Cu" || l == "F") c.front else if (l == "B.Cu" || l == "B") c.back else c.inner).toArgb() }
    fun go(path: Path, fill: Int, stroke: Int, w: Float) { if (fill != 0) { p.style = Paint.Style.FILL; p.color = fill; drawPath(path, p) }; if (stroke != 0 && w > 0) { p.style = Paint.Style.STROKE; p.color = stroke; p.strokeWidth = w; drawPath(path, p) } }
    for (l in s.layers.values) { var f = 0; var st = 0; var w = l.width
        when (look) {
            Look.Schematic -> when (l.role) { "frame" -> { st = c.line.toArgb(); w = px }; "wire" -> { st = c.wire.toArgb(); w = max(0.18f, 1.6f * px) }; "junction" -> f = c.wire.toArgb(); "ground", "pin", "symbol" -> { st = c.ink.toArgb(); w = max(if (l.role == "pin") 0.16f else 0.2f, px) }; "rail", "fault" -> { st = c.bad.toArgb(); w = max(0.2f, px) }; "open" -> { st = c.warn.toArgb(); w = max(0.2f, px) }; "body" -> { f = c.body.toArgb(); st = c.ink.toArgb(); w = max(0.2f, px) } }
            Look.Copper -> when (l.role) { "board" -> f = c.board.toArgb(); "pour" -> f = (copper(l.side) and 0xFFFFFF) or (if (l.side == "B.Cu") 0x33000000 else 0x1F000000); "track" -> st = copper(l.side); "pad" -> f = if (l.side == "thru") c.gold.toArgb() else copper(l.side); "via" -> f = c.gold.toArgb(); "drill", "hole" -> f = c.mask.toArgb(); "silk" -> { st = 0xF2F1F3EE.toInt(); w = max(l.width, 0.1f) } }
            Look.Real -> { if (l.role != "board" && l.role !in setOf("via", "drill", "hole") && l.side !in setOf(side, "$side.Cu", "thru")) continue
                when (l.role) { "board" -> f = 0xFF12493A.toInt(); "pour" -> f = 0xFF17594A.toInt(); "track" -> st = 0xFF227560.toInt(); "pad" -> f = 0xFFD8B45A.toInt(); "via" -> f = 0xFF23705B.toInt(); "drill" -> f = 0xFF0B1512.toInt(); "hole" -> f = c.ground.toArgb(); "silk" -> { st = 0xFFF1F3EE.toInt(); w = max(l.width, 0.1f) } } } }
        if (net != null && look == Look.Copper && l.role in setOf("track", "pad", "via", "pour")) { f = f and 0xFFFFFF or ((f ushr 24) * 35 / 100 shl 24); st = st and 0xFFFFFF or ((st ushr 24) * 35 / 100 shl 24) }
        go(l.path, f, st, w); if (net != null) l.byNet[net]?.let { n -> val g = (if (look == Look.Schematic) c.goldInk else c.gold).toArgb(); go(n, if (f != 0) g else 0, if (st != 0) g else 0, max(w, 2 * px)) } }
    p.style = Paint.Style.FILL
    for (t in s.words) { if (t.size * k < 9) continue; val r = t.role.split(":"); if (look == Look.Real && r.getOrElse(1) { "" } != side) continue
        p.color = if (look != Look.Schematic) 0xFFF1F3EE.toInt() else (if (net != null && t.net == net) c.goldInk else when (r[0]) { "ref" -> c.ink; "label" -> c.goldInk; "rail" -> c.bad; else -> c.ink2 }).toArgb()
        p.typeface = if (r[0] == "pinname") ink.mono else ink.text; p.textAlign = t.align; p.textSize = t.size * 1.25f; drawText(t.s, t.x, t.y + t.size * 0.44f, p) }
}

@Composable fun ink(c: Colors): Ink { val x = LocalContext.current; return remember(c) { Ink(c, ResourcesCompat.getFont(x, R.font.b612)!!, ResourcesCompat.getFont(x, R.font.commit_mono)!!) } }

/** Where the drawing sits: how far it is zoomed past "fits the screen", and which point is in the middle. */
class Place(box: RectF) { var zoom by mutableStateOf(1f); var mid by mutableStateOf(Offset(box.centerX(), box.centerY())) }
fun fit(box: RectF, w: Float, h: Float) = min((w - 32f) / box.width(), (h - 32f) / box.height()).coerceAtLeast(0.01f)

@Composable fun SceneView(s: Scene, look: Look, label: String, modifier: Modifier, selected: String? = null, net: String? = null, onTap: (Hit?) -> Unit = {}) {
    val c = LocalColors.current; val ink = ink(c); val place = remember(s.box) { Place(s.box) }; val tap by rememberUpdatedState(onTap)
    Canvas(modifier.clipToBounds().semantics { contentDescription = label }.pointerInput(s) {
        awaitEachGesture { val d = awaitFirstDown(); var far = false; val from = d.position; val w = size.width.toFloat(); val h = size.height.toFloat(); val f = fit(s.box, w, h)
            do { val e = awaitPointerEvent(); val z = e.calculateZoom(); val pan = e.calculatePan(); if (hypot(e.changes[0].position.x - from.x, e.changes[0].position.y - from.y) > viewConfiguration.touchSlop || e.changes.size > 1) far = true
                if (far) { val m = e.calculateCentroid(); if (m != Offset.Unspecified) { val k = f * place.zoom; place.zoom = (place.zoom * z).coerceIn(0.5f, 60f); val n = f * place.zoom; place.mid = Offset(place.mid.x + (m.x - w / 2) * (1 / k - 1 / n) - pan.x / n, place.mid.y + (m.y - h / 2) * (1 / k - 1 / n) - pan.y / n) }; e.changes.forEach { if (it.positionChanged()) it.consume() } }
            } while (e.changes.any { it.pressed })
            if (!far) { val k = f * place.zoom; val x = (from.x - w / 2) / k + place.mid.x; val y = (from.y - h / 2) / k + place.mid.y; val r = 10.dp.toPx() / k; tap(s.hits.filter { x > it.box.left - r && x < it.box.right + r && y > it.box.top - r && y < it.box.bottom + r }.minByOrNull { hypot(it.box.centerX() - x, it.box.centerY() - y) + it.box.width() * it.box.height() * 0.001f }) } }
    }) { val k = fit(s.box, size.width, size.height) * place.zoom; val at = Offset(place.mid.x - size.width / 2 / k, place.mid.y - size.height / 2 / k)
        drawIntoCanvas { v -> val n = v.nativeCanvas; n.save(); n.scale(k, k); n.translate(-at.x, -at.y); n.scene(s, ink, look, k, net)
            // The registration mark: the same part wears the same mark in every view.
            s.hits.find { it.id == selected }?.let { h -> val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 5f / k; color = (if (look == Look.Schematic) c.goldInk else c.gold).toArgb() }; val r = min(hypot(h.box.width(), h.box.height()) / 2 + 0.4f, min(size.width, size.height) * 0.16f / k); val x = h.box.centerX(); val y = h.box.centerY(); n.drawCircle(x, y, r, p); for ((a, b) in listOf(1 to 0, -1 to 0, 0 to 1, 0 to -1)) n.drawLine(x + a * (r + 6 / k), y + b * (r + 6 / k), x + a * (r + 30 / k), y + b * (r + 30 / k), p) }
            n.restore() }
    }
}
