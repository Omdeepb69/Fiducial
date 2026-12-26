package app.fiducial

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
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
import kotlin.math.max

data class Colors(val dark: Boolean, val ground: Color, val mask: Color, val raised: Color, val sunk: Color, val ink: Color, val ink2: Color, val line: Color, val edge: Color, val gold: Color, val onGold: Color, val goldInk: Color, val goldWash: Color, val bad: Color, val warn: Color, val good: Color, val unsure: Color, val wire: Color, val body: Color, val board: Color, val front: Color, val back: Color, val inner: Color, val lines: List<Color>)
private fun colors(dark: Boolean, v: List<Long>, f: Long, b: Long, i: Long, s: List<Long>): Colors { val c = v.map { Color(it) }; return Colors(dark, c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7], c[8], c[9], c[10], c[11], c[12], c[13], c[14], c[15], c[16], c[17], c[18], Color(f), Color(b), Color(i), s.map { Color(it) }) }
/** White solder mask by day, green solder mask in dark mode, like the desktop. */
val White = colors(false, listOf(0xFFEDF1EF, 0xFFF9FCFA, 0xFFFFFFFF, 0xFFE3EAE6, 0xFF11241C, 0xFF495E54, 0xFFC7D0CC, 0xFF73857C, 0xFFDFB956, 0xFF291D07, 0xFF815C0A, 0xFFF7EDCB, 0xFFC22826, 0xFFA0600B, 0xFF21763C, 0xFF6C5594, 0xFF005C41, 0xFFF9F3E1, 0xFF184735), 0xFFC4522B, 0xFF2F6DB3, 0xFF7A6A2B, listOf(0xFF257DE0, 0xFFF47230, 0xFF00B894, 0xFFF2A600, 0xFFEE7FAC, 0xFF008A17))
val Green = colors(true, listOf(0xFF092119, 0xFF0E2E24, 0xFF173B2E, 0xFF061912, 0xFFE8F1EC, 0xFFA2B9AE, 0xFF2B4A3E, 0xFF69887C, 0xFFDEB95C, 0xFF291D07, 0xFFE6C36B, 0xFF413F1A, 0xFFFB8276, 0xFFF5B75B, 0xFF72D48A, 0xFFC6B1F0, 0xFF82D2A8, 0xFF273C23, 0xFF031B13), 0xFFE8845C, 0xFF6EA8E6, 0xFFC9B45A, listOf(0xFF4A9CF0, 0xFFE76624, 0xFF00A888, 0xFFD28E05, 0xFFE24D8B, 0xFF9887EF))
val LocalColors = staticCompositionLocalOf { White }
val Sans = FontFamily(Font(R.font.b612), Font(R.font.b612_bold, FontWeight.Bold)); val Mono = FontFamily(Font(R.font.commit_mono))
@Composable fun Theme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) = CompositionLocalProvider(LocalColors provides if (dark) Green else White, content = content)

@Composable fun T(s: String, modifier: Modifier = Modifier, size: Int = 15, color: Color? = null, bold: Boolean = false, mono: Boolean = false, lines: Int = Int.MAX_VALUE) = BasicText(s, modifier, TextStyle(color ?: LocalColors.current.ink, size.sp, if (bold) FontWeight.Bold else FontWeight.Normal, fontFamily = if (mono) Mono else Sans, lineHeight = (size * 1.45).sp, fontFeatureSettings = "tnum"), maxLines = lines, overflow = TextOverflow.Ellipsis)
@Composable fun Quiet(s: String, modifier: Modifier = Modifier, size: Int = 13, lines: Int = Int.MAX_VALUE) = T(s, modifier, size, LocalColors.current.ink2, lines = lines)
@Composable fun H(s: String, modifier: Modifier = Modifier, size: Int = 18) = T(s, modifier.semantics { heading() }, size, bold = true)
@Composable fun Btn(s: String, modifier: Modifier = Modifier, main: Boolean = false, on: Boolean = true, bare: Boolean = false, click: () -> Unit) { val c = LocalColors.current; val shape = RoundedCornerShape(5.dp)
    Box(modifier.defaultMinSize(minHeight = 48.dp).clip(shape).background(if (!on) c.sunk else if (main) c.gold else if (bare) Color.Transparent else c.raised).then(if (bare || (main && on)) Modifier else Modifier.border(1.dp, if (on) c.edge else c.line, shape)).clickable(on, role = Role.Button, onClick = click).padding(horizontal = if (bare) 8.dp else 16.dp, vertical = 10.dp), Alignment.Center) { T(s, color = if (!on) c.ink2 else if (main) c.onGold else c.ink, bold = main) } }
@OptIn(ExperimentalLayoutApi::class) @Composable fun Flow(modifier: Modifier = Modifier, content: @Composable FlowRowScope.() -> Unit) = FlowRow(modifier, Arrangement.spacedBy(8.dp), Arrangement.spacedBy(8.dp), content = content)
@Composable fun Field(value: String, change: (String) -> Unit, label: String, modifier: Modifier = Modifier, hint: String = "", lines: Int = 1, keys: KeyboardOptions = KeyboardOptions.Default, hide: VisualTransformation = VisualTransformation.None, mono: Boolean = false, on: Boolean = true, go: (() -> Unit)? = null) { val c = LocalColors.current
    Column(modifier) { if (label.isNotEmpty()) Quiet(label, Modifier.padding(bottom = 4.dp)); BasicTextField(value, change, Modifier.fillMaxWidth().semantics { contentDescription = label.ifEmpty { hint } }, on, textStyle = TextStyle(c.ink, 16.sp, fontFamily = if (mono) Mono else Sans, lineHeight = 23.sp), keyboardOptions = keys, keyboardActions = KeyboardActions(onAny = { go?.invoke() }), singleLine = lines == 1, minLines = lines, visualTransformation = hide, cursorBrush = SolidColor(c.goldInk)) { inner -> Box(Modifier.background(c.raised, RoundedCornerShape(5.dp)).border(1.dp, c.edge, RoundedCornerShape(5.dp)).padding(12.dp)) { if (value.isEmpty()) T(hint, size = 16, color = c.ink2); inner() } } } }
@Composable fun Tabs(items: List<Pair<String, String>>, now: String, modifier: Modifier = Modifier, spread: Boolean = false, pick: (String) -> Unit) { val c = LocalColors.current; val state = rememberLazyListState(max(0, items.indexOfFirst { it.first == now } - 1)); LaunchedEffect(now) { state.animateScrollToItem(max(0, items.indexOfFirst { it.first == now } - 1)) }
    val under = modifier.fillMaxWidth().drawBehind { drawLine(c.line, Offset(0f, size.height), Offset(size.width, size.height), 1.dp.toPx()) }
    val one = @Composable { id: String, name: String, m: Modifier -> Box(m.height(48.dp).clickable(role = Role.Tab) { pick(id) }.semantics { selected = id == now }.drawBehind { if (id == now) drawRect(c.gold, Offset(0f, size.height - 3.dp.toPx()), Size(size.width, 3.dp.toPx())) }.padding(horizontal = if (spread) 2.dp else 13.dp), Alignment.Center) { T(name, size = if (spread) 13 else 14, color = if (id == now) c.ink else c.ink2, lines = 1) } }
    if (spread) Row(under) { items.forEach { (id, name) -> one(id, name, Modifier.weight(1f)) } } else LazyRow(under, state) { items(items) { (id, name) -> one(id, name, Modifier) } } }
@Composable fun Rule(modifier: Modifier = Modifier) = Box(modifier.fillMaxWidth().height(1.dp).background(LocalColors.current.line))
@Composable fun Item(title: String, detail: String = "", modifier: Modifier = Modifier, end: String = "", click: (() -> Unit)? = null) = Column(modifier.fillMaxWidth().then(if (click != null) Modifier.clickable(onClick = click) else Modifier)) { Row(Modifier.fillMaxWidth().defaultMinSize(minHeight = if (click != null) 52.dp else 0.dp).padding(vertical = 9.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) { Column(Modifier.weight(1f)) { T(title, bold = click != null, size = 14); if (detail.isNotEmpty()) Quiet(detail) }; if (end.isNotEmpty()) T(end, size = 14) }; Rule() }
@Composable fun Notice(s: String, modifier: Modifier = Modifier, color: Color? = null) { val c = LocalColors.current; Row(modifier.fillMaxWidth().background(c.sunk).drawBehind { drawRect(color ?: c.gold, size = Size(3.dp.toPx(), size.height)) }.padding(start = 14.dp, top = 10.dp, end = 12.dp, bottom = 10.dp)) { T(s, size = 13) } }
/** Shape and colour both say how serious a finding is. */
@Composable fun Finding(title: String, detail: String, severity: String, click: () -> Unit) { val c = LocalColors.current
    Column(Modifier.fillMaxWidth().clickable(onClick = click)) { Row(Modifier.padding(vertical = 10.dp), Arrangement.spacedBy(10.dp)) { Box(Modifier.padding(top = 6.dp).size(10.dp).then(when (severity) { "error" -> Modifier.background(c.bad); "warning" -> Modifier.background(c.warn, CircleShape); else -> Modifier.border(2.dp, c.unsure) }).semantics { contentDescription = when (severity) { "error" -> "Error"; "warning" -> "Warning"; else -> "Not known" } }); Column { T(title, size = 14, bold = true); Quiet(detail) } }; Rule() } }
@Composable fun Check(on: Boolean, label: String, change: (Boolean) -> Unit) { val c = LocalColors.current; Row(Modifier.fillMaxWidth().defaultMinSize(minHeight = 48.dp).clickable(role = Role.Checkbox) { change(!on) }.semantics { selected = on }, Arrangement.spacedBy(12.dp), Alignment.CenterVertically) { Box(Modifier.size(20.dp).clip(RoundedCornerShape(4.dp)).background(if (on) c.gold else c.raised).border(1.5.dp, if (on) c.goldInk else c.edge, RoundedCornerShape(4.dp)), Alignment.Center) { if (on) Box(Modifier.size(8.dp).background(c.onGold, CircleShape)) }; T(label, size = 14) } }
@Composable fun Mark(size: Int = 24) { val c = LocalColors.current; Box(Modifier.size(size.dp).border(1.5.dp, c.edge, CircleShape), Alignment.Center) { Box(Modifier.size((size * 0.44).dp).background(c.gold, CircleShape)) } }
