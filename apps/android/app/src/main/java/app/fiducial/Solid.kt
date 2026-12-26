package app.fiducial

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.opengl.GLES20.*
import android.opengl.GLSurfaceView
import android.opengl.GLUtils
import android.opengl.Matrix
import android.view.MotionEvent
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.opengles.GL10
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/** Triangles as position, normal and colour, ready for the graphics chip. */
class Mesh { private var a = FloatArray(1 shl 16); var n = 0; private set
    fun tri(p: FloatArray, r: Float, g: Float, b: Float, alpha: Float = 1f) {
        val ux = p[3] - p[0]; val uy = p[4] - p[1]; val uz = p[5] - p[2]; val vx = p[6] - p[0]; val vy = p[7] - p[1]; val vz = p[8] - p[2]; var x = uy * vz - uz * vy; var y = uz * vx - ux * vz; var z = ux * vy - uy * vx; val l = sqrt(x * x + y * y + z * z).coerceAtLeast(1e-9f); x /= l; y /= l; z /= l
        if (n + 30 > a.size) a = a.copyOf(a.size * 2); for (i in 0..2) { a[n++] = p[i * 3]; a[n++] = p[i * 3 + 1]; a[n++] = p[i * 3 + 2]; a[n++] = x; a[n++] = y; a[n++] = z; a[n++] = r; a[n++] = g; a[n++] = b; a[n++] = alpha }
    }
    fun box(x1: Float, y1: Float, z1: Float, x2: Float, y2: Float, z2: Float, r: Float, g: Float, b: Float, alpha: Float) { val v = arrayOf(floatArrayOf(x1, y1, z1), floatArrayOf(x2, y1, z1), floatArrayOf(x2, y2, z1), floatArrayOf(x1, y2, z1), floatArrayOf(x1, y1, z2), floatArrayOf(x2, y1, z2), floatArrayOf(x2, y2, z2), floatArrayOf(x1, y2, z2)); for (f in arrayOf(intArrayOf(0, 2, 1, 3), intArrayOf(4, 5, 6, 7), intArrayOf(0, 1, 5, 4), intArrayOf(1, 2, 6, 5), intArrayOf(2, 3, 7, 6), intArrayOf(3, 0, 4, 7))) { if (f[1] == 2) { tri(v[0] + v[2] + v[1], r, g, b, alpha); tri(v[0] + v[3] + v[2], r, g, b, alpha) } else { tri(v[f[0]] + v[f[1]] + v[f[2]], r, g, b, alpha); tri(v[f[0]] + v[f[2]] + v[f[3]], r, g, b, alpha) } } }
    fun buffer(): FloatBuffer = ByteBuffer.allocateDirect(n * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().apply { put(a, 0, n); position(0) }
}
class Assembly(val solid: Mesh, val clear: Mesh, val face: Bitmap, val w: Float, val h: Float, val estimated: Int, val total: Int)

/** Puts the published part models on the board, using the same placement rules as the desktop view. */
fun assemble(project: JSONObject, models: JSONObject, scene: Scene, ink: Ink): Assembly {
    val board = project.getJSONObject("board"); val o = board.getJSONObject("outline"); val ox = o.getDouble("x").toFloat(); val oy = o.getDouble("y").toFloat(); val w = o.getDouble("w").toFloat(); val h = o.getDouble("h").toFloat(); val cx = ox + w / 2; val cy = oy + h / 2
    val t = board.items("stack").sumOf { it.getDouble("thickness") }.toFloat(); val solid = Mesh(); val clear = Mesh(); val mm = models.getJSONObject("models"); val boxes = models.items("bodies").associateBy { it.getString("id") }
    // Edge of the board. Its two faces are drawn with a picture of the copper and print.
    for ((a, b) in listOf(floatArrayOf(-w / 2, -h / 2) to floatArrayOf(w / 2, -h / 2), floatArrayOf(w / 2, -h / 2) to floatArrayOf(w / 2, h / 2), floatArrayOf(w / 2, h / 2) to floatArrayOf(-w / 2, h / 2), floatArrayOf(-w / 2, h / 2) to floatArrayOf(-w / 2, -h / 2))) { solid.tri(floatArrayOf(a[0], a[1], -t, b[0], b[1], -t, b[0], b[1], 0f), .72f, .69f, .51f); solid.tri(floatArrayOf(a[0], a[1], -t, b[0], b[1], 0f, a[0], a[1], 0f), .72f, .69f, .51f) }
    solid.tri(floatArrayOf(-w / 2, -h / 2, -t, w / 2, h / 2, -t, w / 2, -h / 2, -t), .07f, .29f, .23f); solid.tri(floatArrayOf(-w / 2, -h / 2, -t, -w / 2, h / 2, -t, w / 2, h / 2, -t), .07f, .29f, .23f)
    val p = FloatArray(9)
    for (c in project.values("components")) { val b = c.optJSONObject("board") ?: continue; if (c.optBoolean("dnp")) continue; val front = b.getString("side") == "F"; val x = b.getDouble("x").toFloat() - cx; val y = -(b.getDouble("y").toFloat() - cy); val m = mm.optJSONObject(c.getString("footprint"))
        if (m != null) { val r = Math.toRadians(b.getDouble("rot")).toFloat() * (if (front) 1 else -1); val co = cos(r); val si = sin(r)
            for (s in m.items("meshes")) { val col = s.getJSONArray("color"); val ps = s.getJSONArray("positions"); val ix = s.getJSONArray("indices"); val f = FloatArray(ps.length()) { ps.getDouble(it).toFloat() }; var i = 0
                while (i < ix.length()) { for (j in 0..2) { val q = ix.getInt(i + j) * 3; val a = f[q] * co - f[q + 1] * si; val d = f[q] * si + f[q + 1] * co; p[j * 3] = x + if (front) a else -a; p[j * 3 + 1] = y + d; p[j * 3 + 2] = if (front) f[q + 2] else -t - f[q + 2] }; solid.tri(p, col.getDouble(0).toFloat(), col.getDouble(1).toFloat(), col.getDouble(2).toFloat()); i += 3 } }
        } else boxes[c.getString("id")]?.let { q -> val z = q.getDouble("height").toFloat(); if (z > 0) clear.box(q.getDouble("x1").toFloat() - cx, -(q.getDouble("y2").toFloat() - cy), if (front) 0f else -t - z, q.getDouble("x2").toFloat() - cx, -(q.getDouble("y1").toFloat() - cy), if (front) z else -t, .82f, .86f, .8f, .5f) } }
    val k = min(24f, 2048 / max(w, h)); val face = Bitmap.createBitmap((w * k).toInt(), (h * k).toInt(), Bitmap.Config.ARGB_8888); Canvas(face).apply { scale(k, k); translate(-ox, -oy); scene(scene, ink, Look.Real, k) }
    return Assembly(solid, clear, face, w, h, mm.keys().asSequence().count { mm.isNull(it) }, mm.length())
}

const val PART_V = "uniform mat4 m;attribute vec3 p;attribute vec3 n;attribute vec4 c;varying vec4 o;void main(){gl_Position=m*vec4(p,1.0);float l=0.52+0.42*abs(dot(n,normalize(vec3(-0.35,-0.5,0.8))))+0.1*n.z;o=vec4(c.rgb*l,c.a);}"
const val PART_F = "precision mediump float;varying vec4 o;void main(){gl_FragColor=o;}"
const val FACE_V = "uniform mat4 m;attribute vec3 p;attribute vec2 u;varying vec2 q;void main(){gl_Position=m*vec4(p,1.0);q=u;}"
const val FACE_F = "precision mediump float;varying vec2 q;uniform sampler2D t;void main(){vec4 c=texture2D(t,q);if(c.a<0.5)discard;gl_FragColor=c;}"
fun camera(w: Float, h: Float, ratio: Float, turn: Float, tilt: Float, far: Float): FloatArray { val m = FloatArray(16); val pr = FloatArray(16); val v = FloatArray(16); val d = hypot(w, h) * 1.7f * far / min(1f, ratio * 0.95f); Matrix.perspectiveM(pr, 0, 34f, ratio, d * 0.02f, d * 5); Matrix.setLookAtM(v, 0, d * cos(tilt) * sin(turn), -d * cos(tilt) * cos(turn), d * sin(tilt), 0f, 0f, 0f, 0f, 0f, 1f); Matrix.multiplyMM(m, 0, pr, 0, v, 0); return m }

@SuppressLint("ViewConstructor")
class SolidView(c: Context, val a: Assembly, val ground: Int) : GLSurfaceView(c), GLSurfaceView.Renderer {
    @Volatile private var turn = -0.5f; @Volatile private var tilt = 0.85f; @Volatile private var far = 1f; private var lx = 0f; private var ly = 0f; private var pinch = 0f; private var prog = 0; private var pic = 0; private var tex = 0; private var ratio = 1f
    private val solid = a.solid.buffer(); private val clear = a.clear.buffer()
    private val quad = ByteBuffer.allocateDirect(6 * 5 * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().apply { val x = a.w / 2; val y = a.h / 2; val z = 0.02f; put(floatArrayOf(-x, -y, z, 0f, 1f, x, -y, z, 1f, 1f, x, y, z, 1f, 0f, -x, -y, z, 0f, 1f, x, y, z, 1f, 0f, -x, y, z, 0f, 0f)); position(0) }
    init { setEGLContextClientVersion(2); setEGLConfigChooser(8, 8, 8, 8, 24, 0); setRenderer(this); renderMode = RENDERMODE_WHEN_DIRTY; contentDescription = "3D view of the assembled board. Drag to turn it, pinch to move closer." }
    private fun program(vs: String, fs: String): Int { val p = glCreateProgram(); for ((k, s) in listOf(GL_VERTEX_SHADER to vs, GL_FRAGMENT_SHADER to fs)) { val i = glCreateShader(k); glShaderSource(i, s); glCompileShader(i); glAttachShader(p, i) }; glLinkProgram(p); return p }
    /** Compose can add this view after the last step of a frame. Android makes the surface in the next frame, which never comes on a still screen, so ask for one. */
    override fun onAttachedToWindow() { super.onAttachedToWindow(); wake(40) }
    private fun wake(left: Int) { postDelayed({ if (left > 0 && isAttachedToWindow && !holder.surface.isValid) { requestLayout(); invalidate(); wake(left - 1) } }, 50) }
    override fun onSurfaceCreated(g: GL10?, c: EGLConfig?) {
        prog = program(PART_V, PART_F)
        pic = program(FACE_V, FACE_F)
        val i = IntArray(1); glGenTextures(1, i, 0); tex = i[0]; glBindTexture(GL_TEXTURE_2D, tex); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE); glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE); GLUtils.texImage2D(GL_TEXTURE_2D, 0, a.face, 0)
        glClearColor((ground shr 16 and 255) / 255f, (ground shr 8 and 255) / 255f, (ground and 255) / 255f, 1f); glEnable(GL_DEPTH_TEST)
    }
    override fun onSurfaceChanged(g: GL10?, w: Int, h: Int) { glViewport(0, 0, w, h); ratio = w.toFloat() / h }
    override fun onDrawFrame(g: GL10?) {
        glClear(GL_COLOR_BUFFER_BIT or GL_DEPTH_BUFFER_BIT); val m = camera(a.w, a.h, ratio, turn, tilt, far)
        glUseProgram(pic); glUniformMatrix4fv(glGetUniformLocation(pic, "m"), 1, false, m, 0); glBindTexture(GL_TEXTURE_2D, tex); attr(pic, "p", quad, 3, 0, 20); attr(pic, "u", quad, 2, 3, 20); glDrawArrays(GL_TRIANGLES, 0, 6)
        glUseProgram(prog); glUniformMatrix4fv(glGetUniformLocation(prog, "m"), 1, false, m, 0); mesh(solid, a.solid.n); glEnable(GL_BLEND); glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA); mesh(clear, a.clear.n); glDisable(GL_BLEND)
    }
    private fun mesh(b: FloatBuffer, n: Int) { if (n == 0) return; attr(prog, "p", b, 3, 0, 40); attr(prog, "n", b, 3, 3, 40); attr(prog, "c", b, 4, 6, 40); glDrawArrays(GL_TRIANGLES, 0, n / 10) }
    private fun attr(p: Int, name: String, b: FloatBuffer, n: Int, at: Int, stride: Int) { val i = glGetAttribLocation(p, name); b.position(at); glEnableVertexAttribArray(i); glVertexAttribPointer(i, n, GL_FLOAT, false, stride, b) }
    @SuppressLint("ClickableViewAccessibility") override fun onTouchEvent(e: MotionEvent): Boolean {
        parent.requestDisallowInterceptTouchEvent(true); if (e.pointerCount > 1) { val d = hypot(e.getX(0) - e.getX(1), e.getY(0) - e.getY(1)); if (pinch > 0) far = (far * pinch / d).coerceIn(0.2f, 3f); pinch = d } else { if (e.actionMasked == MotionEvent.ACTION_MOVE && pinch == 0f) { turn -= (e.x - lx) * 0.007f; tilt = (tilt + (e.y - ly) * 0.007f).coerceIn(-1.5f, 1.5f) }; lx = e.x; ly = e.y }
        if (e.actionMasked == MotionEvent.ACTION_UP || e.actionMasked == MotionEvent.ACTION_CANCEL) pinch = 0f; requestRender(); return true
    }
}
