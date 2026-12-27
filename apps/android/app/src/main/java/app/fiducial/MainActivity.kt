package app.fiducial

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) { super.onCreate(savedInstanceState); enableEdgeToEdge(); setContent { Theme { Shell() } } }
    override fun onStart() { super.onStart(); Core.visible = true; Core.live() }
    override fun onStop() { Core.pause(); super.onStop() }
}

private val MAIN = listOf(Station("Boards", "Boards", "boards"), Station("Parts", "Parts", "reel"), Station("Research", "Research", "book"), Station("Bench", "Bench", "plug"), Station("Settings", "Settings", "settings"))
@Composable fun Shell() { val c = LocalColors.current
    Box(Modifier.fillMaxSize().background(c.mask).windowInsetsPadding(WindowInsets.safeDrawing).background(c.ground)) {
        if (Core.api != null) { val s = Core.stack.last(); BackHandler(Core.stack.size > 1) { Core.back() }
            Column { Box(Modifier.weight(1f)) { key(s) { when (s) { Screen.Boards -> BoardsScreen(); Screen.Parts -> PartsScreen(); Screen.Research -> ResearchScreen(); Screen.Bench -> BenchScreen(); Screen.Settings -> SettingsScreen(); Screen.Connect -> Connect(); is Screen.Project -> ProjectScreen(s.id, s.tab); is Screen.Part -> PartScreen(s.id); is Screen.Report -> ReportScreen(s.id) } } }
                if (s !is Screen.Project) Belt(MAIN, when (s) { is Screen.Part, Screen.Parts -> "Parts"; is Screen.Report, Screen.Research -> "Research"; Screen.Bench -> "Bench"; Screen.Settings, Screen.Connect -> "Settings"; else -> "Boards" }) { Core.top(when (it) { "Parts" -> Screen.Parts; "Research" -> Screen.Research; "Bench" -> Screen.Bench; "Settings" -> Screen.Settings; else -> Screen.Boards }) } } }
        Core.notice?.let { n -> LaunchedEffect(n) { delay(if (n.length > 60) 6500 else 4000); if (Core.notice == n) Core.notice = null }; Box(Modifier.align(Alignment.BottomCenter).padding(start = 16.dp, end = 16.dp, bottom = 148.dp).background(c.ink, RoundedCornerShape(9.dp)).clickable { Core.notice = null }.padding(horizontal = 16.dp, vertical = 12.dp).semantics { liveRegion = LiveRegionMode.Polite }) { T(n, color = c.mask, size = 14) } }
    }
}
@Composable fun Page(title: String, back: Boolean = false, content: @Composable ColumnScope.() -> Unit) = Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), Arrangement.spacedBy(14.dp)) { Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) { if (back) IconBtn("back", "Back") { Core.back() }; H(title, Modifier.weight(1f), if (title.length > 24) 22 else 30); if (!Core.online) Quiet(when (Core.engine?.state.takeIf { Core.here }) { null -> "Not connected"; is Engine.State.Failed -> ""; else -> "Starting" }) }; content(); Spacer(Modifier.height(24.dp)) }

@Composable fun Connect() { val c = LocalColors.current; var hosted by remember { mutableStateOf(false) }; var where by remember { mutableStateOf("") }; var code by remember { mutableStateOf("") }; var handle by remember { mutableStateOf("") }; var pass by remember { mutableStateOf("") }; var busy by remember { mutableStateOf(false) }; var wrong by remember { mutableStateOf("") }; val me = "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}".trim()
    fun go() { busy = true; wrong = ""; Core.scope.launch { try { Core.connect(if (hosted) Api.signIn(where, handle, pass, me) else Api.pair(where, code, me)) } catch (e: ApiError) { wrong = e.message ?: "That did not work" } finally { busy = false } } }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp), Arrangement.spacedBy(16.dp)) {
        IconBtn("back", "Back") { Core.back() }; H("Connect a computer", size = 28); Quiet("This is optional. It lets you sync boards, compile firmware and use a board plugged into the computer.", size = 14)
        Tabs(listOf("pc" to "Fiducial on a computer", "web" to "A Fiducial server"), if (hosted) "web" else "pc", spread = true) { hosted = it == "web"; wrong = "" }
        if (hosted) { H("Sign in"); Field(where, { where = it }, "Server address", hint = "boards.example.org", keys = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next)); Field(handle, { handle = it }, "Handle", keys = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Next)); Field(pass, { pass = it }, "Password", keys = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Go), hide = PasswordVisualTransformation(), go = { go() }) }
        else { H("Pair with your computer"); T("On the computer, open Settings, turn on phone access and choose Pair a phone. It shows an address and a code."); Field(where, { where = it }, "Address", hint = "192.168.1.20:7443", keys = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next)); Field(code, { code = it.uppercase().take(16) }, "Code", hint = "XXXX-XXXX-XXXX", mono = true, keys = KeyboardOptions(KeyboardCapitalization.Characters, autoCorrectEnabled = false, keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Go), go = { go() }); Quiet("Both devices must be on the same network. The phone remembers this computer's certificate and refuses any other.") }
        if (wrong.isNotEmpty()) Notice(wrong, state = "error"); Btn(if (busy) "Connecting" else if (hosted) "Sign in" else "Pair", main = true, on = !busy && where.isNotBlank() && if (hosted) handle.isNotBlank() && pass.isNotEmpty() else cleanCode(code).length == 12) { go() }
    }
}
