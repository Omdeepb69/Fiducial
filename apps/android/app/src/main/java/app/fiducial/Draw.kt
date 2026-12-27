package app.fiducial

import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.animation.ValueAnimator
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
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
/** A title also knows the block it names, so it can be drawn above it at a size that stays readable. */
class Word(val s: String, val x: Float, val y: Float, val size: Float, val align: Paint.Align, val role: String, val net: String?, val block: RectF? = null)
class Layer(val role: String, val side: String, val width: Float, val fill: Boolean, val line: Boolean) { val path = Path(); val byNet = HashMap<String, Path>() }

/** The same drawing instructions the desktop uses, gathered into a few large paths so a phone can redraw them at every frame. */
class Scene(o: JSONObject) {
    val box = o.getJSONObject("box").run { RectF(getDouble("x1").toFloat(), getDouble("y1").toFloat(), getDouble("x2").toFloat(), getDouble("y2").toFloat()) }
    val mask: String = o.text("mask").ifEmpty { "green" }; var outline: RectF? = null; private set
    val layers = LinkedHashMap<String, Layer>(); val words = ArrayList<Word>()
    val hits = o.items("hits").map { h -> Hit(h.getString("id"), h.getString("ref"), RectF(h.getDouble("x1").toFloat(), h.getDouble("y1").toFloat(), h.getDouble("x2").toFloat(), h.getDouble("y2").toFloat())) }
    init {
        val a = o.getJSONArray("prims"); var block: RectF? = null
        for (i in 0 until a.length()) { val q = a.getJSONObject(i); val r = q.getString("role").split(":"); val k = q.getString("k"); val net = q.text("net").ifEmpty { null }
            if (k == "text") { words.add(Word(q.getString("s"), q.getDouble("x").toFloat(), q.getDouble("y").toFloat(), q.getDouble("size").toFloat(), when (q.optString("align")) { "left" -> Paint.Align.LEFT; "right" -> Paint.Align.RIGHT; else -> Paint.Align.CENTER }, q.getString("role"), net, if (r[0] == "frametitle") block else null)); continue }
            val w = q.optDouble("w", 0.0).toFloat(); val fill = k == "poly" || q.optBoolean("fill"); val l = layers.getOrPut("${q.getString("role")}|$w|$fill|$k") { Layer(r[0], r.getOrElse(1) { "" }, w, fill, k == "line") }
            val add = { p: Path -> if (k == "circle") p.addCircle(q.getDouble("x").toFloat(), q.getDouble("y").toFloat(), q.getDouble("r").toFloat(), Path.Direction.CW) else { val t = q.getJSONArray("pts"); p.moveTo(t.getDouble(0).toFloat(), t.getDouble(1).toFloat()); var j = 2; while (j < t.length()) { p.lineTo(t.getDouble(j).toFloat(), t.getDouble(j + 1).toFloat()); j += 2 } } }
            if (r[0] == "frame" || r[0] == "board") { val b = RectF(); Path().also(add).computeBounds(b, true); if (r[0] == "frame") block = b else outline = b }
            add(l.path); if (net != null) add(l.byNet.getOrPut(net) { Path() }) }
    }
}

enum class Look { Schematic, Copper, Real, Part, Symbol }
class Ink(val c: Colors, val text: Typeface, val mono: Typeface, val bold: Typeface = text)
private fun hex(s: String) = android.graphics.Color.parseColor(s)
/** Solder mask, copper seen through it, and print. */
val MASKS = mapOf("green" to listOf("#12493a", "#1c6350", "#f1f3ee"), "black" to listOf("#1b1c1f", "#2b2d31", "#f1f3ee"), "blue" to listOf("#123a73", "#1b5196", "#f1f3ee"), "red" to listOf("#8c1c20", "#ad2a2c", "#f7efe9"), "white" to listOf("#e9ebe8", "#d5d9d6", "#1e2022"), "yellow" to listOf("#c99a14", "#dcae2c", "#1e2022"), "purple" to listOf("#3f2160", "#573083", "#f1f3ee")).mapValues { it.value.map(::hex) }
private fun Int.at(alpha: Float) = (this and 0xFFFFFF) or (((this ushr 24) * alpha).toInt() shl 24)

/** `d` is the number of screen pixels in one dp, so lines and the limit for small text look the same on every phone. */
fun android.graphics.Canvas.scene(s: Scene, ink: Ink, look: Look, k: Float, net: String? = null, side: String = "F", hide: Set<String> = emptySet(), d: Float = 1f, part: String = "") {
    val c = ink.c; val p = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG or Paint.LINEAR_TEXT_FLAG).apply { strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }; val px = d / k; val back = side == "B"
    val copper = { l: String -> when (l) { "F.Cu", "F" -> Bed.front; "B.Cu", "B" -> Bed.back; "In1.Cu" -> Bed.in1; else -> Bed.in2 }.toArgb() }; val (mask, under, print) = MASKS[s.mask] ?: MASKS.getValue("green"); val pick = (if (look == Look.Schematic) c.foamInk else Bed.foam).toArgb()
    fun go(path: Path, fill: Int, stroke: Int, w: Float) { if (fill != 0) { p.style = Paint.Style.FILL; p.color = fill; drawPath(path, p) }; if (stroke != 0 && w > 0) { p.style = Paint.Style.STROKE; p.color = stroke; p.strokeWidth = w; drawPath(path, p) } }
    val order = if (look == Look.Copper && back) s.layers.values.sortedBy { l -> when (l.role) { "board" -> 0; "pour" -> 2; "track" -> 4; "pad", "via" -> 6; else -> 8 } + if (l.side.startsWith("B")) 1 else 0 } else s.layers.values
    for (l in order) { var f = 0; var st = 0; var w = l.width; if (l.side in hide || l.role in hide || (l.role == "pad" && "${l.side}.Cu" in hide)) continue
        when (look) {
            Look.Schematic -> when (l.role) { "frame" -> f = c.mask.toArgb().at(if (c.dark) 0.6f else 0.8f); "wire" -> { st = c.lines[2].toArgb(); w = max(0.2f, 1.4f * px) }; "junction" -> f = c.lines[2].toArgb(); "ground", "pin" -> { st = c.ink2.toArgb(); w = max(0.18f, px) }; "symbol" -> { st = c.ink.toArgb(); w = max(0.2f, 1.1f * px) }; "rail" -> { st = c.lines[1].toArgb(); w = max(0.2f, px) }; "fault" -> { st = c.bad.toArgb(); w = max(0.3f, 1.6f * px) }; "open" -> { st = c.warn.toArgb(); w = 0.2f }; "body" -> { f = c.raised.toArgb(); st = c.ink.toArgb(); w = max(0.2f, 1.1f * px) } }
            Look.Copper -> when (l.role) { "board" -> { f = Bed.board.toArgb(); st = Bed.rim.toArgb(); w = 1.4f * px }; "pour" -> f = copper(l.side).at(0.11f); "track" -> st = copper(l.side); "pad" -> f = if (l.side == "thru") Bed.thru.toArgb() else copper(l.side); "via" -> f = Bed.via.toArgb(); "drill" -> f = Bed.bed.toArgb(); "hole" -> { f = Bed.bed.toArgb(); st = Bed.rim.toArgb(); w = 1.1f * px }; "silk" -> { val i = Bed.silk.toArgb().at(if (l.side == side) 0.92f else 0.45f); if (l.fill) f = i else { st = i; w = max(l.width, 0.12f) } } }
            Look.Real -> { if (l.role != "board" && l.role !in setOf("via", "drill", "hole") && l.side !in setOf(side, "$side.Cu", "thru")) continue
                when (l.role) { "board" -> f = mask; "pour" -> f = under.at(0.55f); "track" -> st = under; "pad" -> f = 0xFFDCB968.toInt(); "via" -> f = under; "drill" -> f = 0xFF0B0C0D.toInt(); "hole" -> f = Bed.bed.toArgb(); "silk" -> if (l.fill) f = print else { st = print; w = max(l.width, 0.12f) } } }
            Look.Part -> when (l.role) { "lead" -> { f = 0xFFECEEEF.toInt(); st = 0xFF8C9195.toInt(); w = 0.7f * px }; "pin1" -> f = 0xFF83878B.toInt(); "chipbody" -> f = if (":C" in part) 0xFFB5854F.toInt() else if ("LED" in part) 0xFFF3E6B0.toInt() else 0xFF2B2D30.toInt(); else -> f = 0xFF2B2D30.toInt() }
            Look.Symbol -> { st = 0xFF1C1E20.toInt(); w = max(0.2f, 1.3f * px) } }
        if (net != null && look == Look.Copper && l.role in setOf("track", "pad", "via", "pour")) { f = f.at(0.28f); st = st.at(0.28f) }
        go(l.path, f, st, w); if (net != null) l.byNet[net]?.let { n -> go(n, if (f != 0) pick else 0, if (st != 0) pick else 0, max(w * 1.5f, 2 * px)) } }
    if (look == Look.Part || look == Look.Symbol) return
    p.style = Paint.Style.FILL; val far = look == Look.Schematic && k < 4.6f * d
    for (t in s.words) { val r = t.role.split(":")
        // From far away the parts are too small to read, so each block says what it is instead.
        if (t.block != null) { if (!far) { p.textSize = t.size * 1.25f; p.typeface = ink.text; p.color = c.ink2.toArgb(); p.textAlign = t.align; if (t.size * k > 5 * d) drawText(t.s, t.x, t.y + t.size * 0.44f, p); continue }; p.typeface = ink.bold; p.color = c.ink.toArgb(); p.textAlign = Paint.Align.LEFT; p.textSize = 12.5f * px; var name = t.s; val wide = t.block.width(); val now = p.measureText(name); if (now > wide) { p.textSize *= max(0.8f, wide / now); while (name.length > 2 && p.measureText(name) > wide) name = name.dropLast(2).trimEnd() + "…" }; drawText(name, t.block.left, t.block.top - 4 * px, p); continue }
        if (t.size * k < (if (look == Look.Schematic) 5f else 4.5f) * d) continue; if (look == Look.Real && r.getOrElse(1) { "" } != side) continue; if (r[0] in hide) continue
        p.color = when (look) { Look.Real -> print; Look.Copper -> Bed.silk.toArgb().at(if (r.getOrElse(1) { side } == side) 1f else 0.45f); else -> (if (net != null && t.net == net) c.foamInk else when (r[0]) { "ref" -> c.ink; "label" -> c.lines[0]; "rail" -> c.lines[1]; else -> c.ink2 }).toArgb() }
        p.typeface = if (r[0] == "pinname") ink.mono else if (r[0] == "ref" || look != Look.Schematic) ink.bold else ink.text; p.textAlign = t.align; p.textSize = t.size * 1.25f
        if (back) { save(); translate(t.x, 0f); scale(-1f, 1f); drawText(t.s, 0f, t.y + t.size * 0.44f, p); restore() } else drawText(t.s, t.x, t.y + t.size * 0.44f, p) }
}

@Composable fun ink(c: Colors): Ink { val x = LocalContext.current; return remember(c) { val f = { id: Int -> ResourcesCompat.getFont(x, id)!! }; Ink(c, f(R.font.archivo), f(R.font.commit_mono), f(R.font.archivo_bold)) } }

/** Where the drawing sits: how far it is zoomed past "fits the screen", and which point is in the middle. */
class Place(box: RectF) { var zoom by mutableStateOf(1f); var mid by mutableStateOf(Offset(box.centerX(), box.centerY())); private val home = mid; fun reset() { zoom = 1f; mid = home } }
fun fit(box: RectF, w: Float, h: Float, margin: Float = 32f) = min((w - margin) / box.width(), (h - margin) / box.height()).coerceAtLeast(0.01f)
/** People can turn animations off for the whole phone. */
fun calm() = !ValueAnimator.areAnimatorsEnabled()

/** One finger pans, two zoom. A finger that starts on the selected part carries it instead, when moving is allowed. */
@Composable fun SceneView(s: Scene, look: Look, label: String, modifier: Modifier, selected: String? = null, net: String? = null, side: String = "F", hide: Set<String> = emptySet(), place: Place = remember(s.box) { Place(s.box) }, sweep: Int = 0, onMove: ((Hit, Float, Float) -> Unit)? = null, onTap: (Hit?) -> Unit = {}) {
    val c = LocalColors.current; val ink = ink(c); val tap by rememberUpdatedState(onTap); val move by rememberUpdatedState(onMove); val chosen by rememberUpdatedState(selected); var held by remember(s) { mutableStateOf<Pair<Hit, Offset>?>(null) }; val bed = look == Look.Copper || look == Look.Real; val flip = side == "B" && bed; val turn = { x: Float -> if (flip) s.box.left + s.box.right - x else x }
    val gantry = remember { Animatable(1f) }; LaunchedEffect(sweep) { if (sweep > 0 && !calm()) { gantry.snapTo(0f); gantry.animateTo(1f, tween(1500, easing = FastOutSlowInEasing)) } }
    Canvas(modifier.clipToBounds().background(if (bed) Bed.bed else c.ground).semantics { contentDescription = label }.pointerInput(s, flip) {
        awaitEachGesture { val down = awaitFirstDown(); var far = false; val from = down.position; val w = size.width.toFloat(); val h = size.height.toFloat(); val f = fit(s.box, w, h, 44.dp.toPx()); val r = 12.dp.toPx() / (f * place.zoom)
            val x = turn((from.x - w / 2) / (f * place.zoom) + place.mid.x); val y = (from.y - h / 2) / (f * place.zoom) + place.mid.y; fun near(q: Hit) = x > q.box.left - r && x < q.box.right + r && y > q.box.top - r && y < q.box.bottom + r
            val part = if (move != null) s.hits.find { it.id == chosen && near(it) } else null; var carry = part != null
            do { val e = awaitPointerEvent(); val z = e.calculateZoom(); val pan = e.calculatePan(); if (e.changes.size > 1) carry = false; if (hypot(e.changes[0].position.x - from.x, e.changes[0].position.y - from.y) > viewConfiguration.touchSlop || e.changes.size > 1) far = true
                if (far) { val m = e.calculateCentroid(); if (carry) { val k = f * place.zoom; val t = e.changes[0].position; held = part!! to Offset((t.x - from.x) / k * if (flip) -1 else 1, (t.y - from.y) / k) } else { held = null; if (m != Offset.Unspecified) { val k = f * place.zoom; place.zoom = (place.zoom * z).coerceIn(0.5f, 60f); val n = f * place.zoom; place.mid = Offset(place.mid.x + (m.x - w / 2) * (1 / k - 1 / n) - pan.x / n, place.mid.y + (m.y - h / 2) * (1 / k - 1 / n) - pan.y / n) } }; e.changes.forEach { if (it.positionChanged()) it.consume() } }
            } while (e.changes.any { it.pressed })
            val moved = held; if (far && carry && moved != null) move?.invoke(moved.first, moved.second.x, moved.second.y) else held = null
            if (!far) tap(s.hits.filter(::near).minByOrNull { hypot(it.box.centerX() - x, it.box.centerY() - y) + it.box.width() * it.box.height() * 0.001f }) }
    }) { val d = density; val k = fit(s.box, size.width, size.height, 44.dp.toPx()) * place.zoom; val at = Offset(place.mid.x - size.width / 2 / k, place.mid.y - size.height / 2 / k)
        val step = listOf(1f, 2f, 5f, 10f, 20f, 50f, 100f, 200f).find { it * k >= 15.dp.toPx() } ?: 500f; val dot = if (bed) Color.White.copy(alpha = 0.15f) else c.edge.copy(alpha = 0.35f); var gx = kotlin.math.ceil(at.x / step) * step
        while (gx < at.x + size.width / k) { var gy = kotlin.math.ceil(at.y / step) * step; while (gy < at.y + size.height / k) { drawCircle(dot, 0.8f * d, Offset((gx - at.x) * k, (gy - at.y) * k)); gy += step }; gx += step }
        drawIntoCanvas { v -> val n = v.nativeCanvas; n.save(); n.scale(k, k); n.translate(-at.x, -at.y); if (flip) { n.translate(s.box.left + s.box.right, 0f); n.scale(-1f, 1f) }; val pen = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 2.4f * d / k; color = (if (bed) Bed.foam else c.foamInk).toArgb() }; val go = gantry.value; val line = s.box.left + s.box.width() * go
            n.save(); if (go < 1f) n.clipRect(s.box.left - 50, s.box.top - 50, line, s.box.bottom + 50); n.scene(s, ink, look, k, net, side, hide, d); n.restore()
            // The gantry crosses the bed once, and leaves the finished layout behind it.
            if (go < 1f) { pen.strokeWidth = 1.4f * d / k; n.drawLine(line, s.box.top - 500, line, s.box.bottom + 500, pen); val hy = s.box.centerY() + kotlin.math.sin(go * 19f) * s.box.height() * 0.38f; pen.strokeWidth = 2.6f * d / k; n.drawCircle(line, hy, 13 * d / k, pen); pen.style = Paint.Style.FILL; n.drawCircle(line, hy, 3.6f * d / k, pen); pen.style = Paint.Style.STROKE }
            val lift = held; s.hits.find { it.id == selected }?.let { h -> val o = lift?.second ?: Offset.Zero; val b = RectF(h.box).apply { offset(o.x, o.y) }
                if (lift != null) { n.save(); n.clipRect(b); n.drawColor(Bed.board.toArgb()); n.translate(o.x, o.y); n.scene(s, ink, look, k, null, side, hide, d); n.restore(); pen.strokeWidth = 1f * d / k; pen.alpha = 130; n.drawLine(b.centerX(), s.box.top - 500, b.centerX(), s.box.bottom + 500, pen); n.drawLine(s.box.left - 500, b.centerY(), s.box.right + 500, b.centerY(), pen); pen.alpha = 255 }
                // Corner brackets, like the frame a placement camera draws around a part.
                pen.strokeWidth = 2.6f * d / k; val m = 5 * d / k; val l = min(13 * d / k, min(b.width(), b.height()) / 2.4f + m); for ((x, y, i, j) in listOf(listOf(b.left - m, b.top - m, 1f, 1f), listOf(b.right + m, b.top - m, -1f, 1f), listOf(b.right + m, b.bottom + m, -1f, -1f), listOf(b.left - m, b.bottom + m, 1f, -1f))) { n.drawLine(x + i * l, y, x, y, pen); n.drawLine(x, y, x, y + j * l, pen) } }
            n.restore() }
    }
}
/** A whole board at a given scale, as it comes back from the factory. */
@Composable fun Thumb(s: Scene, k: Float, label: String, modifier: Modifier = Modifier) { val c = LocalColors.current; val ink = ink(c); Canvas(modifier.size((s.box.width() * k).dp, (s.box.height() * k).dp).semantics { if (label.isNotEmpty()) contentDescription = label }) { drawIntoCanvas { val n = it.nativeCanvas; val f = size.width / s.box.width(); n.save(); n.scale(f, f); n.translate(-s.box.left, -s.box.top); n.scene(s, ink, Look.Real, f, d = density); n.restore() } } }
/** A part the way it lies in its tape, or its symbol when it has no footprint. */
@Composable fun Lying(s: Scene, id: String, w: Int, h: Int, symbol: Boolean = false) { val ink = ink(LocalColors.current); Canvas(Modifier.size(w.dp, h.dp)) { val turn = s.box.height() > s.box.width() * 1.25f; val bw = if (turn) s.box.height() else s.box.width(); val bh = if (turn) s.box.width() else s.box.height(); val k = min(min(size.width / bw, size.height / bh), 26 * density); drawIntoCanvas { v -> val n = v.nativeCanvas; n.save(); n.translate(size.width / 2, size.height / 2); if (turn) n.rotate(90f); n.scale(k, k); n.translate(-s.box.centerX(), -s.box.centerY()); n.scene(s, ink, if (symbol) Look.Symbol else Look.Part, k, d = density, part = id); n.restore() } } }
