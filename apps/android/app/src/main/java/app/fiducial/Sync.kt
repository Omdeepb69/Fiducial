package app.fiducial

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** The revision each side had when they last held the same thing. The two count on their own. */
data class Seen(val mine: Int, val theirs: Int)
enum class Move { Push, Pull, Both }

/** Decides what has to travel. A board that was synced before and is now missing on one side was deleted there, so the other copy is left alone and not sent back. */
fun plan(mine: Map<String, Int>, theirs: Map<String, Int>, seen: Map<String, Seen>): Map<String, Move> = (mine.keys + theirs.keys).mapNotNull { id ->
    val m = mine[id]; val t = theirs[id]; val s = seen[id]
    val move = when { m == null -> if (s == null) Move.Pull else null; t == null -> if (s == null) Move.Push else null; s == null -> Move.Both; m != s.mine && t != s.theirs -> Move.Both; m != s.mine -> Move.Push; t != s.theirs -> Move.Pull; else -> null }
    move?.let { id to it }
}.toMap()

fun same(a: Any?, b: Any?): Boolean = when {
    a is JSONObject && b is JSONObject -> a.length() == b.length() && a.keys().asSequence().all { b.has(it) && same(a.get(it), b.get(it)) }
    a is JSONArray && b is JSONArray -> a.length() == b.length() && (0 until a.length()).all { same(a.get(it), b.get(it)) }
    a is Number && b is Number -> a.toDouble() == b.toDouble()
    else -> a == b
}

/** Brings the boards on this phone and on a computer together. Nothing is ever overwritten that the other side has not seen. */
class Sync(c: Context, private val mine: Api, private val theirs: Api, private val me: String) {
    private val prefs = c.getSharedPreferences("sync", Context.MODE_PRIVATE); private val key = theirs.link.fingerprint ?: theirs.link.base
    private val seen: MutableMap<String, Seen> = JSONObject(prefs.getString(key, "{}")!!).let { o -> o.keys().asSequence().associateWith { k -> o.getJSONArray(k).let { Seen(it.getInt(0), it.getInt(1)) } }.toMutableMap() }
    private fun note(id: String, m: Int, t: Int) { seen[id] = Seen(m, t); prefs.edit().putString(key, JSONObject(seen.mapValues { (_, v) -> JSONArray(listOf(v.mine, v.theirs)) }).toString()).apply() }
    private suspend fun revs(a: Api) = a.list("/sync").objects().associate { it.getString("id") to it.getInt("rev") }
    private suspend fun whole(a: Api, id: String) = a.get("/projects/$id").getJSONObject("project")
    private suspend fun give(to: Api, id: String, p: JSONObject, base: Int?, from: String) = to.put("/sync/$id", JSONObject().put("project", p).put("from", from).apply { if (base != null) put("base", base) }).getInt("rev")

    /** Says in one sentence what happened. */
    suspend fun run(): String {
        val m = revs(mine); val t = revs(theirs); val may = theirs.link.may("edit"); var sent = 0; var got = 0; var held = 0; val both = ArrayList<String>()
        for ((id, move) in plan(m, t, seen)) when (move) {
            Move.Push -> if (!may) held++ else { val p = whole(mine, id); note(id, p.getInt("rev"), give(theirs, id, p, t[id], me)); sent++ }
            Move.Pull -> { val p = whole(theirs, id); note(id, give(mine, id, p, m[id], theirs.link.name), p.getInt("rev")); got++ }
            Move.Both -> { val a = whole(mine, id); val b = whole(theirs, id); val bare = { p: JSONObject -> JSONObject(p.toString()).apply { remove("rev"); remove("updated") } }
                if (!same(bare(a), bare(b))) { val name = "${a.getString("name")} (from the phone)".take(110); val copy = (mine.post("/projects/import", JSONObject().put("project", JSONObject(a.toString()).put("name", name))) as JSONObject).getString("project"); if (may) { val p = whole(mine, copy); note(copy, p.getInt("rev"), give(theirs, copy, p, null, me)) }
                    note(id, give(mine, id, b, a.getInt("rev"), theirs.link.name), b.getInt("rev")); both.add(a.getString("name")) } else note(id, a.getInt("rev"), b.getInt("rev")) }
        }
        return listOfNotNull("Sent $sent".takeIf { sent > 0 }, "received $got".takeIf { got > 0 }).joinToString(", ").replaceFirstChar { it.uppercase() }.ifEmpty { if (both.isEmpty() && held == 0) "Everything was already the same" else "" }.let { if (it.isEmpty()) it else "$it." } +
            (if (both.isEmpty()) "" else " ${both.joinToString()} changed in both places, so both versions were kept.") + (if (held > 0) " $held stayed on the phone, because it was not given permission to edit there." else "")
    }
}
