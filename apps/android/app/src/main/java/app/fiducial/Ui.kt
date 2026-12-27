package app.fiducial

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

data class Colors(val dark: Boolean, val ground: Color, val mask: Color, val raised: Color, val sunk: Color, val ink: Color, val ink2: Color, val line: Color, val edge: Color, val foam: Color, val onFoam: Color, val foamInk: Color, val foamWash: Color, val bad: Color, val warn: Color, val good: Color, val unsure: Color, val tape: Color, val onTape: Color, val hole: Color, val pocket: Color, val lines: List<Color>)
private fun colors(dark: Boolean, vararg v: Long): Colors { val c = v.map { Color(it) }; return Colors(dark, c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7], c[8], c[9], c[10], c[11], c[12], c[13], c[14], c[15], c[16], c[17], c[18], c[19], c.drop(20)) }
/** Pale machine grey by day, graphite at night, like the desktop. Pink marks the next step and everything an agent touches. */
val Light = colors(false, 0xFFD7DAD7, 0xFFE9ECE9, 0xFFFDFEFD, 0xFFCBCFCB, 0xFF191D19, 0xFF4B504B, 0xFFBBBFBB, 0xFF717671, 0xFFFB9EB8, 0xFF36111B, 0xFF9E2D52, 0xFFF9D2DC, 0xFFBA1F1C, 0xFF975800, 0xFF006E33, 0xFF216188, 0xFFFBFAF7, 0xFF211F1A, 0xFF888680, 0xFFCCCBC3, 0xFF257DE0, 0xFFF47230, 0xFF00B894, 0xFFF2A600, 0xFFEE7FAC, 0xFF008A17)
val Dark = colors(true, 0xFF181715, 0xFF242320, 0xFF33312E, 0xFF11100F, 0xFFF1F0ED, 0xFFB2AFAB, 0xFF3B3936, 0xFF7D7A75, 0xFFFCA6BD, 0xFF36111B, 0xFFFFB4C7, 0xFF472A32, 0xFFFF7062, 0xFFF6B84D, 0xFF69D98D, 0xFF87C8E8, 0xFFCECCC6, 0xFF211F1A, 0xFF23221E, 0xFFA19E96, 0xFF4A9CF0, 0xFFE76624, 0xFF00A888, 0xFFD28E05, 0xFFE24D8B, 0xFF9887EF)
/** The machine bed is dark in both themes, so copper always has the same colours. */
object Bed { val bed = Color(0xFF0E0F10); val board = Color(0xFF212428); val rim = Color(0xFFC9CCD0); val front = Color(0xFFF0703F); val back = Color(0xFF4B97F6); val in1 = Color(0xFFC4A52C); val in2 = Color(0xFF2FB596); val thru = Color(0xFFDCB968); val via = Color(0xFFD3D7DA); val silk = Color(0xFFF2F3F3); val foam = Color(0xFFF7A9BF); val ink2 = Color(0xFFB9BCC0) }
val LocalColors = staticCompositionLocalOf { Light }
val Sans = FontFamily(Font(R.font.archivo), Font(R.font.archivo_bold, FontWeight.Bold)); val Wide = FontFamily(Font(R.font.archivo_wide)); val Mono = FontFamily(Font(R.font.commit_mono))
@Composable fun Theme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) = CompositionLocalProvider(LocalColors provides if (dark) Dark else Light, content = content)

@Composable fun T(s: String, modifier: Modifier = Modifier, size: Int = 15, color: Color? = null, bold: Boolean = false, mono: Boolean = false, lines: Int = Int.MAX_VALUE) = BasicText(s, modifier, TextStyle(color ?: LocalColors.current.ink, size.sp, if (bold) FontWeight.Bold else FontWeight.Normal, fontFamily = if (mono) Mono else Sans, lineHeight = (size * 1.42).sp, fontFeatureSettings = "tnum"), maxLines = lines, overflow = TextOverflow.Ellipsis)
@Composable fun Quiet(s: String, modifier: Modifier = Modifier, size: Int = 13, lines: Int = Int.MAX_VALUE) = T(s, modifier, size, LocalColors.current.ink2, lines = lines)
@Composable fun H(s: String, modifier: Modifier = Modifier, size: Int = 18, color: Color? = null) = if (size < 17) T(s, modifier.semantics { heading() }, size, color, bold = true) else BasicText(s, modifier.semantics { heading() }, TextStyle(color ?: LocalColors.current.ink, size.sp, fontFamily = Wide, lineHeight = (size * 1.14).sp, letterSpacing = (-0.012 * size).sp, fontFeatureSettings = "tnum"))

private val shapes = HashMap<String, androidx.compose.ui.graphics.Path>()
@Composable fun Ico(name: String, size: Int = 22, color: Color? = null) { val ink = color ?: LocalColors.current.ink; val p = remember(name) { shapes.getOrPut(name) { PathParser().parsePathString(ICONS[name] ?: error("No icon $name")).toPath() } }
    Canvas(Modifier.size(size.dp)) { scale(this.size.width / 24f, Offset.Zero) { drawPath(p, ink, style = Stroke(if (name == "more") 3f else 1.75f, cap = StrokeCap.Round, join = StrokeJoin.Round)) } } }
/** A round, quiet button that is only a drawing. Its name is spoken. */
@Composable fun IconBtn(icon: String, name: String, modifier: Modifier = Modifier, on: Boolean = true, held: Boolean = false, color: Color? = null, click: () -> Unit) { val c = LocalColors.current
    Box(modifier.size(48.dp).padding(2.dp).clip(RoundedCornerShape(9.dp)).background(if (held) c.ink else Color.Transparent).clickable(on, role = Role.Button, onClick = click).semantics { contentDescription = name; if (held) selected = true }, Alignment.Center) { Ico(icon, color = if (held) c.mask else if (!on) c.ink2.copy(alpha = 0.45f) else color) } }
/** What can be done with the drawing above it, within reach of a thumb. */
@Composable fun ToolRow(modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) { val c = LocalColors.current; val s = RoundedCornerShape(12.dp); Row(modifier.shadow(10.dp, s).clip(s).background(c.raised).horizontalScroll(rememberScrollState()).padding(horizontal = 4.dp, vertical = 2.dp), verticalAlignment = Alignment.CenterVertically, content = content) }

@Composable fun Btn(s: String, modifier: Modifier = Modifier, main: Boolean = false, on: Boolean = true, bare: Boolean = false, icon: String? = null, click: () -> Unit) { val c = LocalColors.current; val shape = RoundedCornerShape(8.dp); val ink = if (!on) c.ink2 else if (main) c.onFoam else c.ink
    Row(modifier.defaultMinSize(minHeight = 48.dp).clip(shape).background(if (bare) Color.Transparent else if (!on) c.sunk else if (main) c.foam else c.raised).then(if (bare || (main && on)) Modifier else Modifier.border(1.dp, if (on) c.edge.copy(alpha = 0.55f) else c.line, shape)).clickable(on, role = Role.Button, onClick = click).padding(horizontal = if (bare) 10.dp else 16.dp, vertical = 10.dp), Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), Alignment.CenterVertically) { if (icon != null) Ico(icon, 19, ink); T(s, color = ink, bold = true) } }
@OptIn(ExperimentalLayoutApi::class) @Composable fun Flow(modifier: Modifier = Modifier, gap: Int = 8, content: @Composable FlowRowScope.() -> Unit) = FlowRow(modifier, Arrangement.spacedBy(gap.dp), Arrangement.spacedBy(gap.dp), content = content)
@Composable fun Field(value: String, change: (String) -> Unit, label: String, modifier: Modifier = Modifier, hint: String = "", lines: Int = 1, keys: KeyboardOptions = KeyboardOptions.Default, hide: VisualTransformation = VisualTransformation.None, mono: Boolean = false, on: Boolean = true, go: (() -> Unit)? = null) { val c = LocalColors.current; val shape = RoundedCornerShape(8.dp)
    Column(modifier) { if (label.isNotEmpty()) Quiet(label, Modifier.padding(bottom = 4.dp)); BasicTextField(value, change, Modifier.fillMaxWidth().semantics { contentDescription = label.ifEmpty { hint } }, on, textStyle = TextStyle(c.ink, 16.sp, fontFamily = if (mono) Mono else Sans, lineHeight = 23.sp), keyboardOptions = keys, keyboardActions = KeyboardActions(onAny = { go?.invoke() }), singleLine = lines == 1, minLines = lines, visualTransformation = hide, cursorBrush = SolidColor(c.foamInk)) { inner -> Box(Modifier.defaultMinSize(minHeight = 48.dp).background(if (c.dark) c.sunk else c.raised, shape).border(1.dp, c.edge, shape).padding(12.dp), Alignment.CenterStart) { if (value.isEmpty()) T(hint, size = 16, color = c.ink2); inner() } } } }
/** A few choices of the same kind, side by side. */
@Composable fun Tabs(items: List<Pair<String, String>>, now: String, modifier: Modifier = Modifier, spread: Boolean = false, pick: (String) -> Unit) { val c = LocalColors.current; val shape = RoundedCornerShape(9.dp)
    Row((if (spread) modifier.fillMaxWidth() else modifier.horizontalScroll(rememberScrollState())).clip(shape).background(c.sunk).padding(3.dp)) { items.forEach { (id, name) -> Box((if (spread) Modifier.weight(1f) else Modifier).height(42.dp).clip(RoundedCornerShape(7.dp)).background(if (id == now) c.raised else Color.Transparent).clickable(role = Role.Tab) { pick(id) }.semantics { selected = id == now }.padding(horizontal = if (spread) 4.dp else 13.dp), Alignment.Center) { T(name, size = 14, color = if (id == now) c.ink else c.ink2, bold = true, lines = 1) } } } }
data class Station(val id: String, val name: String, val icon: String, val lamp: String = "")
/** The conveyor along the bottom. In a project, the board itself travels to the station you open. */
@Composable fun Belt(items: List<Station>, now: String, board: (@Composable () -> Unit)? = null, pick: (String) -> Unit) { val c = LocalColors.current
    BoxWithConstraints(Modifier.fillMaxWidth().background(c.mask).drawBehind { var x = 0f; val a = 6.dp.toPx(); val g = 11.dp.toPx(); while (x < size.width) { drawRect(c.edge.copy(alpha = 0.5f), Offset(x, 0f), Size(a, 2.dp.toPx())); x += g } }.padding(top = 5.dp)) { val each = maxWidth / items.size; val at by animateDpAsState(each * items.indexOfFirst { it.id == now }.coerceAtLeast(0), tween(190), label = "carrier")
        Row { items.forEach { s -> val here = s.id == now; Box(Modifier.width(each).height(56.dp).clickable(role = Role.Tab) { pick(s.id) }.semantics { selected = here }) { Column(Modifier.fillMaxSize().padding(top = 6.dp), Arrangement.spacedBy(2.dp), Alignment.CenterHorizontally) { Box(Modifier.size(30.dp, 26.dp), Alignment.Center) { if (!here || board == null) Ico(s.icon, 23, if (here) c.ink else c.ink2) }; T(s.name, size = 12, color = if (here) c.ink else c.ink2, bold = here, lines = 1) }; if (s.lamp.isNotEmpty()) Box(Modifier.align(Alignment.TopCenter).offset(17.dp, 4.dp)) { Lamp(s.lamp) } } } }
        if (board != null) Box(Modifier.offset(x = at).width(each).height(38.dp), Alignment.Center) { board() } } }
/** Shape and colour both say it: a dot is fine, a diamond wants a look, a square is wrong, a ring is not known. */
@Composable fun Lamp(state: String, modifier: Modifier = Modifier) { val c = LocalColors.current; Canvas(modifier.size(10.dp).semantics { when (state) { "error" -> contentDescription = "Error"; "warning" -> contentDescription = "Warning"; "unknown", "info" -> contentDescription = "Not known"; "agent" -> contentDescription = "Agent" } }) { val r = size.minDimension / 2; when (state) { "error" -> drawRect(c.bad); "warning" -> { val p = androidx.compose.ui.graphics.Path().apply { moveTo(r, 0f); lineTo(2 * r, r); lineTo(r, 2 * r); lineTo(0f, r); close() }; drawPath(p, c.warn) }; "good" -> drawCircle(c.good, r * 0.9f); "agent" -> drawCircle(c.foam, r * 0.9f); "off" -> drawCircle(c.edge, r * 0.8f); else -> drawCircle(c.unsure, r * 0.72f, style = Stroke(r * 0.5f)) } } }
@Composable fun Rule(modifier: Modifier = Modifier) = Box(modifier.fillMaxWidth().height(1.dp).background(LocalColors.current.line))
@Composable fun Item(title: String, detail: String = "", modifier: Modifier = Modifier, end: String = "", icon: String? = null, click: (() -> Unit)? = null) = Column(modifier.fillMaxWidth().then(if (click != null) Modifier.clickable(onClick = click) else Modifier)) { Row(Modifier.fillMaxWidth().defaultMinSize(minHeight = if (click != null) 54.dp else 0.dp).padding(vertical = 9.dp), Arrangement.spacedBy(13.dp), Alignment.CenterVertically) { if (icon != null) Ico(icon); Column(Modifier.weight(1f)) { T(title, bold = click != null, size = 15); if (detail.isNotEmpty()) Quiet(detail) }; if (end.isNotEmpty()) T(end, size = 14); if (click != null && end.isEmpty() && icon == null) Ico("right", 18, LocalColors.current.ink2) }; Rule() }
@Composable fun Notice(s: String, modifier: Modifier = Modifier, state: String = "agent") { val c = LocalColors.current; Row(modifier.fillMaxWidth().background(c.sunk, RoundedCornerShape(8.dp)).padding(13.dp), Arrangement.spacedBy(11.dp)) { Lamp(state, Modifier.padding(top = 1.dp).offset(y = 4.dp)); T(s, size = 14) } }
@Composable fun Finding(title: String, detail: String, severity: String, ask: (() -> Unit)? = null, click: () -> Unit) = Column(Modifier.fillMaxWidth().clickable(onClick = click)) { Row(Modifier.padding(vertical = 10.dp), Arrangement.spacedBy(12.dp)) { Lamp(severity, Modifier.offset(y = 6.dp)); Column(Modifier.weight(1f)) { T(title, size = 15, bold = true); Quiet(detail) }; if (ask != null) IconBtn("agent", "Ask an agent about: $title", color = LocalColors.current.foamInk, click = ask) }; Rule() }
@Composable fun Check(on: Boolean, label: String, change: (Boolean) -> Unit) { val c = LocalColors.current; Row(Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp).clickable(role = Role.Checkbox) { change(!on) }.semantics { selected = on }, Arrangement.spacedBy(12.dp), Alignment.CenterVertically) { Box(Modifier.size(22.dp).clip(RoundedCornerShape(5.dp)).background(if (on) c.foam else c.raised).border(1.5.dp, if (on) c.foamInk else c.edge, RoundedCornerShape(5.dp)), Alignment.Center) { if (on) Ico("check", 17, c.onFoam) }; T(label, size = 15) } }
@Composable fun Mark(size: Int = 26) { val c = LocalColors.current; Canvas(Modifier.size(size.dp)) { val u = this.size.width / 32; val w = 2.2f * u; val m = 16 * u; for ((a, b) in listOf(Offset(m, u) to Offset(m, 8 * u), Offset(m, 24 * u) to Offset(m, 31 * u), Offset(u, m) to Offset(8 * u, m), Offset(24 * u, m) to Offset(31 * u, m))) drawLine(c.ink, a, b, w); drawCircle(c.ink, 10.5f * u, Offset(m, m), style = Stroke(w)); drawCircle(c.foam, 4.6f * u, Offset(m, m)) } }

/** A panel that comes up over the drawing. Pull its handle up for more, down to put it away. */
@Composable fun Sheet(close: () -> Unit, modifier: Modifier = Modifier, full: Boolean = false, peek: Int = 300, content: @Composable ColumnScope.() -> Unit) { val c = LocalColors.current; var tall by remember { mutableStateOf(full) }; var pulled by remember { mutableStateOf(0f) }; val shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp)
    Column(modifier.fillMaxWidth().then(if (tall) Modifier.fillMaxHeight() else Modifier.heightIn(max = peek.dp)).shadow(18.dp, shape).clip(shape).background(c.mask).pointerInput(Unit) { }) {
        Box(Modifier.fillMaxWidth().height(28.dp).pointerInput(full) { detectVerticalDragGestures(onDragStart = { pulled = 0f }, onDragEnd = { val far = 36.dp.toPx(); if (pulled < -far) tall = true else if (pulled > far) { if (tall && !full) tall = false else close() } }) { _, d -> pulled += d } }.semantics { contentDescription = "Pull up for more, down to close" }, Alignment.Center) { Box(Modifier.size(40.dp, 4.dp).background(c.edge, CircleShape)) }
        content() } }
