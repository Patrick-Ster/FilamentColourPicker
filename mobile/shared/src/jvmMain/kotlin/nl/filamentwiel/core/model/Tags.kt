package nl.filamentwiel.core.model

import nl.filamentwiel.core.api.Field
import nl.filamentwiel.core.api.Kind
import nl.filamentwiel.core.api.Model
import nl.filamentwiel.core.api.ValueErr
import nl.filamentwiel.core.db.Row
import nl.filamentwiel.core.db.Sql

/** Port van app/tags.py. */
object Tags {
    private val SEP = Regex("""[\s:\-]""")
    private val UID = Regex("""^[0-9A-Z]{4,64}$""")
    private val TRAY = Regex("""^[0-9A-F]{8,64}$""")

    class BadUid : Exception("Ongeldige tag-ID: alleen letters/cijfers, 4–64 tekens")

    fun normalizeUid(raw: Any?): String {
        val uid = SEP.replace(raw?.toString() ?: "", "").uppercase()
        if (!UID.matches(uid)) throw BadUid()
        return uid
    }

    fun prettyUid(uid: String): String =
        if (Regex("[0-9A-F]+").matches(uid) && uid.length % 2 == 0) uid.chunked(2).joinToString(":") else uid

    private fun tray(v: Any?): String? {
        if (v == null || v == "") return null
        val t = SEP.replace(v.toString(), "").uppercase()
        if (!TRAY.matches(t)) throw ValueErr("Ongeldig tray-ID")
        return t
    }

    private fun uidCheck(v: Any?): Any? = try { normalizeUid(v) } catch (e: BadUid) { throw ValueErr(e.message!!) }

    val IN = Model(listOf(
        Field("uid", Kind.STR, required = true, nullable = false, check = ::uidCheck),
        Field("filament_id", Kind.STR),
        Field("spool_id", Kind.INT),
        Field("tray_uid", Kind.STR, check = ::tray),
    ), after = { d -> if ((d["filament_id"] == null) == (d["spool_id"] == null)) throw ValueErr("Koppel de tag aan een filament óf aan een spool") })

    val SCAN = Model(listOf(
        Field("uid", Kind.STR, required = true, nullable = false, check = ::uidCheck),
        Field("source", Kind.STR),
        Field("blocks", Kind.STR_MAP, maxLength = 24),
    ))

    private const val SELECT = "SELECT t.uid, t.spool_id, t.last_seen_at, COALESCE(t.filament_id, s.filament_id) AS filament_id" +
        " FROM tags t LEFT JOIN spools s ON s.id = t.spool_id"

    fun resolve(db: Sql, uid: String): LinkedHashMap<String, Any?>? = db.one("$SELECT WHERE t.uid = ?", uid)?.let(::fromRow)

    fun fromRow(r: Row): LinkedHashMap<String, Any?> = linkedMapOf(
        "uid" to r.string("uid"), "label" to prettyUid(r.string("uid")!!), "filament_id" to r.string("filament_id"),
        "spool_id" to r.long("spool_id"), "kind" to if (r["spool_id"] != null) "spool" else "filament",
        "last_seen_at" to r.string("last_seen_at"),
    )

    fun forFilament(db: Sql, fid: String) =
        db.query("$SELECT WHERE t.filament_id = ? OR s.filament_id = ? ORDER BY t.spool_id IS NOT NULL, t.created_at", fid, fid).map(::fromRow)
}
