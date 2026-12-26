package app.fiducial

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.IOException
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLException
import javax.net.ssl.X509TrustManager

class ApiError(val status: Int, message: String) : IOException(message)

/** Where this phone is connected. A paired computer is known by its certificate, a hosted server by its web address. */
data class Link(val base: String, val token: String, val fingerprint: String?, val name: String, val scopes: Set<String>) {
    fun may(scope: String) = scope in scopes
    fun json(): String = JSONObject().put("base", base).put("token", token).put("fingerprint", fingerprint ?: "").put("name", name).put("scopes", scopes.joinToString(",")).toString()
    companion object { fun of(s: String) = JSONObject(s).run { Link(getString("base"), getString("token"), getString("fingerprint").ifEmpty { null }, getString("name"), getString("scopes").split(",").toSet()) } }
}

fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }
fun fingerprint(c: X509Certificate) = hex(MessageDigest.getInstance("SHA-256").digest(c.encoded))
fun hmac(code: String, text: String): String = Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(code.toByteArray(), "HmacSHA256")); hex(doFinal(text.toByteArray())) }
fun cleanCode(s: String) = s.uppercase().filter { it in "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" }

/** Accepts exactly one certificate. While pairing there is none yet, so the one that was seen goes into the proof instead. */
private class Pin(val want: String?, val seen: (String) -> Unit) : X509TrustManager {
    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = throw CertificateException("Not a server")
    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) { val got = fingerprint(chain[0]); if (want != null && got != want) throw CertificateException("This is not the computer you paired with"); seen(got) }
    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}
private fun client(pinned: Boolean, want: String?, seen: (String) -> Unit = {}): OkHttpClient = OkHttpClient.Builder().connectTimeout(8, TimeUnit.SECONDS).readTimeout(120, TimeUnit.SECONDS).pingInterval(20, TimeUnit.SECONDS).apply {
    if (pinned) { val t = Pin(want, seen); val ssl = SSLContext.getInstance("TLS").apply { init(null, arrayOf(t), SecureRandom()) }; sslSocketFactory(ssl.socketFactory, t); hostnameVerifier { _, _ -> true } }
}.build()

private val JSON = "application/json".toMediaType()
private suspend fun OkHttpClient.send(base: String, token: String?, method: String, path: String, body: JSONObject?): Any = withContext(Dispatchers.IO) {
    val r = Request.Builder().url("$base/api$path").method(method, if (method == "GET") null else (body ?: JSONObject()).toString().toRequestBody(JSON)); if (token != null) r.header("Authorization", "Bearer $token")
    try { newCall(r.build()).execute().use { a -> val t = a.body?.string().orEmpty(); if (!a.isSuccessful) throw ApiError(a.code, runCatching { JSONObject(t).getString("error") }.getOrDefault("The server answered ${a.code}")); JSONTokener(t).nextValue() } }
    catch (e: ApiError) { throw e }
    catch (e: SSLException) { throw ApiError(0, if (generateSequence<Throwable>(e) { it.cause }.any { it is CertificateException }) "This is not the computer you paired with. Pair again if you moved Fiducial to a new one." else "The secure connection failed.") }
    catch (e: IOException) { throw ApiError(0, "The computer is not answering. Check that Fiducial is open and that both devices are on the same network.") }
}

class Download(val name: String, val type: String, val bytes: ByteArray)

/** A place that keeps boards and answers for them: this phone, a paired computer or a server. */
interface Api {
    val link: Link
    suspend fun send(method: String, path: String, body: JSONObject?): Any
    suspend fun file(path: String): Download
    suspend fun get(path: String): JSONObject = send("GET", path, null) as JSONObject
    suspend fun list(path: String): JSONArray = send("GET", path, null) as JSONArray
    suspend fun post(path: String, body: JSONObject = JSONObject()): Any = send("POST", path, body)
    suspend fun put(path: String, body: JSONObject): JSONObject = send("PUT", path, body) as JSONObject
    suspend fun delete(path: String): Any = send("DELETE", path, null)

    companion object {
        operator fun invoke(link: Link): Remote = Remote(link)
        /** Both sides prove they know the code for the certificate the phone really saw, so nobody can stand in between. */
        suspend fun pair(address: String, typed: String, device: String): Link {
            val host = address.trim().removePrefix("https://").trimEnd('/').let { if (it.contains(':')) it else "$it:7443" }; val base = "https://$host"
            if (base.toHttpUrlOrNull() == null) throw ApiError(0, "That address does not look right. It is shown on the computer, for example 192.168.1.20:7443.")
            val code = cleanCode(typed); if (code.length != 12) throw ApiError(0, "The code has 12 letters and digits.")
            var seen = ""; val http = client(true, null) { seen = it }; (http.send(base, null, "GET", "/status", null) as JSONObject).let { if (it.optString("name") != "Fiducial") throw ApiError(0, "Something else is running at that address.") }
            val first = seen; val nonce = hex(ByteArray(16).also { SecureRandom().nextBytes(it) }); val exact = client(true, first)
            val r = exact.send(base, null, "POST", "/pair", JSONObject().put("proof", hmac(code, "phone:$nonce:$first")).put("nonce", nonce).put("device", device)) as JSONObject
            if (!MessageDigest.isEqual(r.getString("confirm").toByteArray(), hmac(code, "desktop:$nonce:$first").toByteArray())) throw ApiError(0, "The computer could not prove that it showed this code. Nothing was saved.")
            return Link(base, r.getString("token"), first, r.getString("computer"), r.getJSONArray("scopes").strings().toSet())
        }
        suspend fun signIn(address: String, handle: String, password: String, device: String): Link {
            val base = "https://" + address.trim().removePrefix("https://").trimEnd('/'); val url = base.toHttpUrlOrNull(); if (url == null || address.trim().startsWith("http://")) throw ApiError(0, "Enter a secure address that starts with https.")
            val r = client(false, null).send(base, null, "POST", "/login", JSONObject().put("handle", handle.trim()).put("password", password).put("device", device)) as JSONObject
            return Link(base, r.getString("token"), null, url.host, r.getJSONArray("scopes").strings().toSet())
        }
    }
}

class Remote(override val link: Link) : Api {
    val http = client(link.fingerprint != null, link.fingerprint)
    override suspend fun send(method: String, path: String, body: JSONObject?): Any = http.send(link.base, link.token, method, path, body)
    override suspend fun file(path: String): Download = withContext(Dispatchers.IO) { try { http.newCall(Request.Builder().url("${link.base}/api$path").header("Authorization", "Bearer ${link.token}").build()).execute().use { a -> if (!a.isSuccessful) throw ApiError(a.code, "The computer could not make that file"); Download(Regex("filename=\"([^\"]+)\"").find(a.header("Content-Disposition").orEmpty())?.groupValues?.get(1) ?: "file", a.header("Content-Type") ?: "application/octet-stream", a.body!!.bytes()) } } catch (e: ApiError) { throw e } catch (e: IOException) { throw ApiError(0, "The computer is not answering.") } }
    fun live(): Request = Request.Builder().url("${link.base}/api/live").header("Authorization", "Bearer ${link.token}").build()
}

/** Encrypts with a key that never leaves the phone's key store. */
object Safe {
    private fun key(): SecretKey { val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }; (ks.getKey("link", null) as? SecretKey)?.let { return it }; return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run { init(KeyGenParameterSpec.Builder("link", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build()); generateKey() } }
    fun seal(s: String): String { val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }; return Base64.encodeToString(c.iv + c.doFinal(s.toByteArray()), Base64.NO_WRAP) }
    fun open(s: String): String { val b = Base64.decode(s, Base64.NO_WRAP); val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, b, 0, 12)) }; return String(c.doFinal(b, 12, b.size - 12)) }
}
/** Remembers the paired computer. */
class Vault(c: Context) {
    private val prefs = c.getSharedPreferences("link", Context.MODE_PRIVATE)
    fun save(l: Link) = prefs.edit().putString("v", Safe.seal(l.json())).apply()
    fun load(): Link? = runCatching { Link.of(Safe.open(prefs.getString("v", null) ?: return null)) }.getOrNull()
    fun clear() { prefs.edit().clear().apply() }
    /** Whether the screens showed the computer when the app was last used. */
    var away: Boolean get() = prefs.getBoolean("away", false); set(v) { prefs.edit().putBoolean("away", v).apply() }
}

fun JSONArray.objects(): List<JSONObject> = (0 until length()).map { getJSONObject(it) }
fun JSONArray.strings(): List<String> = (0 until length()).map { getString(it) }
fun JSONObject.items(k: String): List<JSONObject> = optJSONArray(k)?.objects() ?: emptyList()
fun JSONObject.words(k: String): List<String> = optJSONArray(k)?.strings() ?: emptyList()
fun JSONObject.text(k: String): String = if (isNull(k)) "" else optString(k)
fun JSONObject.values(k: String): List<JSONObject> = optJSONObject(k)?.let { o -> o.keys().asSequence().mapNotNull { o.optJSONObject(it) }.toList() } ?: emptyList()
fun enc(s: String): String = java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20")
