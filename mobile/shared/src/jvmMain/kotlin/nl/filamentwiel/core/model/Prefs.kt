package nl.filamentwiel.core.model

import nl.filamentwiel.core.api.ErrorItem
import nl.filamentwiel.core.api.Field
import nl.filamentwiel.core.api.Kind
import nl.filamentwiel.core.api.Model
import nl.filamentwiel.core.api.Settings
import nl.filamentwiel.core.api.ValidationException
import nl.filamentwiel.core.api.ValueErr
import nl.filamentwiel.core.db.Sql

/**
 * app/prefs.py: instellingen die je in de app wijzigt (tabel `settings`). De standaard komt uit
 * [Settings] (op de server de omgevingsvariabelen); een rij overschrijft die, null zet terug.
 */
object Prefs {
    val KEYS = listOf("low_stock", "default_nozzle", "dry_days", "backup_keep", "backup_hour", "public_url", "printer")

    data class Values(
        val lowStock: Int,
        val defaultNozzle: String,
        val dryDays: Map<String, Int>,
        val backupKeep: Int,
        val backupHour: Int,
        val publicUrl: String?,
        /** Printer voor het printadvies: name, enclosed, max_nozzle, max_bed (zie [Advice]). */
        val printer: Map<String, Any?> = Advice.PRINTER_DEFAULT,
    )

    fun defaults(s: Settings): LinkedHashMap<String, Any?> = linkedMapOf(
        "low_stock" to s.lowStock.toLong(), "default_nozzle" to s.defaultNozzle,
        "dry_days" to LinkedHashMap(s.dryDays.mapValues { it.value.toLong() }), "backup_keep" to s.backupKeep.toLong(),
        "backup_hour" to s.backupHour.toLong(), "public_url" to s.publicUrl,
        "printer" to Advice.PRINTER_DEFAULT,
    )

    fun stored(db: Sql): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        for (r in db.query("SELECT key, value FROM settings ORDER BY key")) {
            val k = r.string("key") ?: continue
            if (k !in KEYS) continue
            out[k] = try { Model.plain(kotlinx.serialization.json.Json.parseToJsonElement(r.string("value") ?: continue)) } catch (e: Exception) { continue }
        }
        return out
    }

    private fun merged(db: Sql, s: Settings): LinkedHashMap<String, Any?> {
        val values = defaults(s)
        for ((k, v) in stored(db)) {
            if (k == "dry_days" && v is Map<*, *>) {
                @Suppress("UNCHECKED_CAST")
                val table = LinkedHashMap(values["dry_days"] as Map<String, Any?>)
                for ((m, d) in v) table[m.toString()] = d
                values[k] = table
            } else values[k] = v
        }
        return values
    }

    fun load(db: Sql, s: Settings): Values {
        val v = merged(db, s)
        @Suppress("UNCHECKED_CAST")
        val dry = (v["dry_days"] as Map<String, Any?>).mapValues { (it.value as Number).toInt() }
        return Values(
            (v["low_stock"] as Number).toInt(), v["default_nozzle"] as String, LinkedHashMap(dry),
            (v["backup_keep"] as Number).toInt(), (v["backup_hour"] as Number).toInt(), v["public_url"] as String?,
            @Suppress("UNCHECKED_CAST") (v["printer"] as Map<String, Any?>),
        )
    }

    fun out(db: Sql, s: Settings): LinkedHashMap<String, Any?> {
        val v = merged(db, s)
        v["defaults"] = defaults(s)
        v["changed"] = stored(db).keys.sorted()
        return v
    }

    private fun blankToNull(v: Any?): Any? = if (v == "") null else v

    val IN = Model(listOf(
        Field("low_stock", Kind.INT, ge = 0.0, le = 10000.0),
        Field("default_nozzle", Kind.STR, check = { v -> blankToNull(v)?.let { Variants.normalizeNozzle(it) } }),
        Field("dry_days", Kind.ANY, check = { v -> v?.let { dryDays(it) } }),
        Field("backup_keep", Kind.INT, ge = 0.0, le = 365.0),
        Field("backup_hour", Kind.INT, ge = 0.0, le = 23.0),
        Field("public_url", Kind.STR, maxLength = 200, check = { v -> blankToNull(v)?.let { url(it as String) } }),
        Field("printer", Kind.ANY, check = { v -> v?.let { Advice.PRINTER_IN.validatePlain(it) } }),
    ), forbidExtra = true, strip = true)

    private fun dryDays(v: Any): Map<String, Long> {
        val map = v as? Map<*, *>
            ?: throw ValidationException(listOf(ErrorItem("dict_type", listOf("dry_days"), "Input should be a valid dictionary", v)))
        if (map.size > 60) throw ValueErr("Droogtermijnen: hooguit 60 materialen")
        val table = LinkedHashMap<String, Long>()
        for ((key, days) in map) {
            val name = key.toString().trim().uppercase()
            if (name.isEmpty() || name.length > 20) throw ValueErr("Droogtermijnen: materiaalnaam van 1 tot 20 tekens")
            val d = (days as? Long) ?: (days as? Int)?.toLong()
            if (d == null || d !in 0..3650) throw ValueErr("Droogtermijn voor $name: een heel aantal dagen van 0 tot 3650 (0 = nooit)")
            table[name] = d
        }
        return table
    }

    private fun url(v: String): String {
        if (!(v.startsWith("http://") || v.startsWith("https://")) || v.length < 10 || " " in v) {
            throw ValueErr("Adres voor QR-labels: begint met http:// of https://, bv. https://filament.voorbeeld.nl")
        }
        return v.trimEnd('/')
    }

    /** [data]: alleen de meegegeven velden. */
    fun save(db: Sql, data: Map<String, Any?>, s: Settings, now: String) {
        @Suppress("UNCHECKED_CAST")
        val base = defaults(s)["dry_days"] as Map<String, Any?>
        for ((key, value0) in data) {
            var value = value0
            if (key == "dry_days" && value is Map<*, *>) {
                val own = value.filter { (k, d) -> base[k.toString()] != d }
                value = if (own.isEmpty()) null else own.entries.associate { it.key.toString() to it.value }
            }
            if (key == "printer" && value is Map<*, *> && value == Advice.PRINTER_DEFAULT) value = null
            if (value == null) {
                db.exec("DELETE FROM settings WHERE key = ?", key)
            } else {
                val text = PyJson.dumps(if (value is Map<*, *>) value.entries.sortedBy { it.key.toString() }.associate { it.key.toString() to it.value } else value, ensureAscii = false)
                db.exec("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)" +
                    " ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at", key, text, now)
            }
        }
    }
}
