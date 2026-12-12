package nl.filamentwiel.core.model

import nl.filamentwiel.core.Py
import nl.filamentwiel.core.api.Field
import nl.filamentwiel.core.api.Kind
import nl.filamentwiel.core.api.Model
import nl.filamentwiel.core.db.Row
import nl.filamentwiel.core.db.Sql
import java.time.LocalDate

/** Port van app/spools.py. Een spool is hier een Map met de kolommen van de tabel. */
object Spools {
    const val DEFAULT_LOW_STOCK = 150
    val FIELDS = listOf("net_weight", "tare_weight", "remaining", "status", "weighed_at", "opened_at", "dried_at", "price", "shop", "notes")
    val PRICE_FIELDS = listOf("price", "shop")
    val STATUSES = listOf("sealed", "open", "empty")
    const val ORDER = "CASE status WHEN 'open' THEN 0 WHEN 'sealed' THEN 1 ELSE 2 END, id"

    fun parsePrice(v: String): Any? {
        var t = v.replace("€", "").replace("EUR", "").replace(" ", "").trim()
        if (t.isEmpty()) return null
        if (',' in t) t = t.replace(".", "").replace(",", ".")
        return pyFloat(t) ?: v
    }

    /** float(text) zoals Python (zonder de Java-achtervoegsels d/f). */
    fun pyFloat(t: String): Double? {
        val s = t.trim().replace("_", "")
        return when (s.lowercase()) {
            "inf", "+inf", "infinity", "+infinity" -> Double.POSITIVE_INFINITY
            "-inf", "-infinity" -> Double.NEGATIVE_INFINITY
            "nan", "+nan", "-nan" -> Double.NaN
            else -> if (Regex("""[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?""").matches(s)) s.toDouble() else null
        }
    }

    fun costOf(spool: Map<String, Any?>, grams: Double): Double? {
        val price = (spool["price"] as Number?)?.toDouble() ?: return null
        val net = (spool["net_weight"] as Number?)?.toDouble() ?: return null
        if (net == 0.0 || grams <= 0) return null
        return Py.money(price * grams / net)
    }

    private val base = listOf(
        Field("net_weight", Kind.INT, nullable = false, default = 1000L, ge = 1.0, le = 10000.0),
        Field("tare_weight", Kind.INT, ge = 0.0, le = 3000.0),
        Field("remaining", Kind.INT, ge = 0.0, le = 10000.0),
        Field("status", Kind.STR, nullable = false, default = "sealed", literal = STATUSES),
        Field("opened_at", Kind.DATE),
        Field("dried_at", Kind.DATE),
        Field("price", Kind.FLOAT, ge = 0.0, le = 10000.0),
        Field("shop", Kind.STR, maxLength = 100),
        Field("notes", Kind.STR, maxLength = 1000),
    )

    private fun blankPrice(d: MutableMap<String, Any?>) {
        Model.blankToNull(d)
        (d["price"] as? String)?.let { d["price"] = parsePrice(it) }
    }

    val IN = Model(base, forbidExtra = true, strip = true, before = ::blankPrice)
    val IMPORT = Model(base + Field("weighed_at", Kind.STR, maxLength = 40), forbidExtra = true, strip = true, before = ::blankPrice)
    val WEIGH = Model(listOf(
        Field("gross", Kind.INT, required = true, nullable = false, ge = 0.0, le = 13000.0),
        Field("tare_weight", Kind.INT, ge = 0.0, le = 3000.0),
    ), forbidExtra = true)
    val USE = Model(listOf(Field("grams", Kind.INT, required = true, nullable = false, ge = 1.0, le = 10000.0)), forbidExtra = true)
    val DRIED = Model(listOf(Field("date", Kind.DATE)), forbidExtra = true, before = { Model.blankToNull(it) })
    val LOAD = Model(listOf(
        Field("printer", Kind.STR, required = true, nullable = false, minLength = 1, maxLength = 60),
        Field("slot", Kind.INT, ge = 1.0, le = 32.0),
    ), forbidExtra = true, strip = true)
    val USAGE = Model(listOf(
        Field("grams", Kind.FLOAT, required = true, nullable = false, gt = 0.0, le = 10000.0),
        Field("printer", Kind.STR, maxLength = 60),
        Field("slot", Kind.INT, ge = 1.0, le = 32.0),
        Field("uid", Kind.STR, maxLength = 80),
        Field("job", Kind.STR, maxLength = 200),
    ), forbidExtra = true, strip = true, before = { d ->
        Model.blankToNull(d)
        for (k in listOf("grams", "slot")) {
            val v = d[k]
            if (v is String) {
                val s = v.trim().replace(",", ".")
                d[k] = if (s.lowercase() in setOf("none", "unknown", "unavailable", "null")) null else s
            }
        }
    })

    /** normalize(): kolomwaarden met de afgeleide regels voor restant en status. */
    fun normalize(data: Map<String, Any?>, current: Map<String, Any?>?, today: LocalDate): LinkedHashMap<String, Any?> {
        val d = LinkedHashMap<String, Any?>()
        for (f in base) d[f.name] = data[f.name]
        if (data.containsKey("weighed_at")) d["weighed_at"] = data["weighed_at"]
        for (k in listOf("opened_at", "dried_at")) d[k] = (d[k] as LocalDate?)?.toString()
        if (d["status"] == "empty") d["remaining"] = 0L
        else if (d["remaining"] == null) d["remaining"] = current?.get("remaining") ?: d["net_weight"]
        if (d["status"] == "open" && d["opened_at"] == null) {
            d["opened_at"] = current?.get("opened_at")?.takeIf { it.toString().isNotEmpty() } ?: today.toString()
        }
        return d
    }

    fun afterChange(spool: Map<String, Any?>, remaining: Long, today: LocalDate): LinkedHashMap<String, Any?> {
        val rem = maxOf(0L, remaining)
        val ch = linkedMapOf<String, Any?>("remaining" to rem)
        val status = spool["status"]
        if (rem == 0L) ch["status"] = "empty"
        else if (status == "sealed" && rem < (spool["net_weight"] as Number).toLong()) ch["status"] = "open"
        else if (status == "empty") ch["status"] = "open"
        if (ch["status"] == "open" && (spool["opened_at"]?.toString()).isNullOrEmpty()) ch["opened_at"] = today.toString()
        return ch
    }

    fun stockFrom(total: Long, active: Long, remaining: Long, low: Int): LinkedHashMap<String, Any?> = when {
        total == 0L -> Stock.empty()
        active == 0L -> Stock.of("empty")
        else -> Stock.of(if (remaining <= low) "low" else "ok", active, remaining)
    }

    fun stockMap(db: Sql, low: Int, fid: String? = null, dryDays: Map<String, Int>, today: LocalDate): Map<String, LinkedHashMap<String, Any?>> {
        var sql = "SELECT filament_id, COUNT(*) AS total, SUM(status != 'empty') AS active," +
            " SUM(CASE WHEN status != 'empty' THEN remaining ELSE 0 END) AS rem," +
            " SUM(CASE WHEN status != 'empty' AND price IS NOT NULL AND net_weight > 0 THEN price * remaining / net_weight END) AS val" +
            " FROM spools"
        val args = mutableListOf<Any?>()
        if (fid != null) { sql += " WHERE filament_id = ?"; args += fid }
        sql += " GROUP BY filament_id"
        val out = LinkedHashMap<String, LinkedHashMap<String, Any?>>()
        for (r in db.query(sql, *args.toTypedArray())) {
            val st = stockFrom(r.long("total") ?: 0, r.long("active") ?: 0, r.long("rem") ?: 0, low)
            r.double("val")?.let { st["value"] = Py.money(it) }
            out[r.string("filament_id")!!] = st
        }
        for ((f, n) in dueCounts(db, dryDays, fid, today)) out[f]?.set("dry", n)
        for ((f, rate) in Forecast.rates(db, today, fid)) {
            val st = out[f] ?: continue
            if (st["state"] == "ok" || st["state"] == "low") {
                val (days, perWeek) = Forecast.estimate(st["remaining"] as Long, rate)
                st["days_left"] = days
                st["per_week"] = perWeek
            }
        }
        return out
    }

    class Due(val spool: Map<String, Any?>, val material: String, val state: Map<String, Any?>)

    fun dueSpools(db: Sql, dryDays: Map<String, Int>, fid: String? = null, today: LocalDate): List<Due> {
        var sql = "SELECT s.*, f.material AS _material FROM spools s JOIN filaments f ON f.id = s.filament_id WHERE s.status = 'open'"
        val args = mutableListOf<Any?>()
        if (fid != null) { sql += " AND s.filament_id = ?"; args += fid }
        val out = mutableListOf<Due>()
        for (r in db.query(sql, *args.toTypedArray())) {
            val d = r.toMap()
            val material = d["_material"] as String
            val st = Drying.state(d, material, dryDays, today)
            if (st["due"] == true) out += Due(d, material, st)
        }
        return out
    }

    fun dueCounts(db: Sql, dryDays: Map<String, Int>, fid: String?, today: LocalDate): Map<String, Long> {
        val counts = LinkedHashMap<String, Long>()
        for (d in dueSpools(db, dryDays, fid, today)) {
            val f = d.spool["filament_id"] as String
            counts[f] = (counts[f] ?: 0L) + 1
        }
        return counts
    }

    /** Spool.from_row → uitvoer (veldvolgorde als het pydantic-model). */
    fun out(row: Map<String, Any?>, material: String?, dryDays: Map<String, Int>, today: LocalDate): LinkedHashMap<String, Any?> {
        val d = row.filterKeys { !it.startsWith("_") }
        val net = (d["net_weight"] as Number?)?.toLong() ?: 0L
        val remaining = (d["remaining"] as Number?)?.toLong() ?: 0L
        val o = LinkedHashMap<String, Any?>()
        o["id"] = d["id"]; o["filament_id"] = d["filament_id"]; o["net_weight"] = net; o["tare_weight"] = d["tare_weight"]
        o["remaining"] = remaining; o["status"] = d["status"]
        for (k in listOf("weighed_at", "opened_at", "dried_at", "notes", "printer", "slot")) o[k] = d[k]
        val price = (d["price"] as Number?)?.toDouble()
        o["price"] = price
        o["shop"] = d["shop"]
        o["price_per_kg"] = null
        o["value"] = null
        if (price != null && net != 0L) {
            o["price_per_kg"] = Py.money(price * 1000 / net)
            o["value"] = costOf(d, remaining.toDouble()) ?: 0.0
        }
        o["percent"] = if (net != 0L) maxOf(0L, minOf(100L, Py.round(100.0 * remaining / net))) else 0L
        o["dry"] = if (material != null) Drying.state(d, material, dryDays, today) else Drying.empty()
        o["created_at"] = d["created_at"]
        o["updated_at"] = d["updated_at"]
        return o
    }

    fun summary(spools: List<Map<String, Any?>>): String {
        if (spools.isEmpty()) return "geen"
        val active = spools.filter { it["status"] != "empty" }
        val grams = active.sumOf { (it["remaining"] as Number?)?.toLong() ?: 0L }
        val parts = mutableListOf("${spools.size} spool" + if (spools.size != 1) "s" else "")
        if (active.isNotEmpty()) parts += "$grams g"
        if (active.size != spools.size) parts += "${spools.size - active.size} op"
        return parts.joinToString(" · ")
    }

    fun lastPrices(db: Sql): Map<String, Map<String, Any?>> {
        val out = LinkedHashMap<String, Map<String, Any?>>()
        for (r in db.query("SELECT filament_id, price, shop, net_weight FROM spools WHERE price IS NOT NULL AND net_weight > 0 ORDER BY created_at, id")) {
            out[r.string("filament_id")!!] = linkedMapOf("price" to r.double("price"), "shop" to r.string("shop"), "net_weight" to r.long("net_weight"),
                "price_per_kg" to Py.money(r.double("price")!! * 1000 / r.long("net_weight")!!))
        }
        return out
    }

    fun rowMap(r: Row): Map<String, Any?> = r.toMap()
}
