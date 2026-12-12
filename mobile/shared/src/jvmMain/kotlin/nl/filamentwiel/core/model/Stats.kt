package nl.filamentwiel.core.model

import nl.filamentwiel.core.Py
import nl.filamentwiel.core.db.Sql
import java.time.LocalDate
import java.time.temporal.ChronoUnit

/** Port van app/stats.py en app/today.py. */
object Stats {
    const val MAX_MONTHS = 120
    const val TOP_FILAMENTS = 15

    fun monthsBack(today: LocalDate, n: Int): List<String> {
        var y = today.year; var m = today.monthValue
        val out = mutableListOf<String>()
        repeat(n) {
            out += "%04d-%02d".format(y, m)
            m -= 1
            if (m == 0) { y -= 1; m = 12 }
        }
        return out.reversed()
    }

    fun build(db: Sql, months0: Int?, today: LocalDate): LinkedHashMap<String, Any?> {
        val first = db.scalar("SELECT MIN(created_at) FROM usage") as String?
        val months = months0 ?: run {
            val n = if (first != null) {
                val f = LocalDate.parse(first.substring(0, 10))
                (today.year - f.year) * 12 + today.monthValue - f.monthValue + 1
            } else 1
            maxOf(1, minOf(MAX_MONTHS, n))
        }
        val keys = monthsBack(today, months)
        val start = keys[0] + "-01"
        val rows = db.query("SELECT u.filament_id, u.grams, u.cost, u.source, u.created_at, f.material, f.brand, f.color_name, f.color_hex" +
            " FROM usage u LEFT JOIN filaments f ON f.id = u.filament_id WHERE u.created_at >= ?", start)
        val perMonth = LinkedHashMap<String, LinkedHashMap<String, Any?>>()
        for (k in keys) perMonth[k] = linkedMapOf("month" to k, "grams" to 0L, "cost" to 0.0, "prints" to 0L)
        val perMat = LinkedHashMap<String, LinkedHashMap<String, Any?>>()
        val perFil = LinkedHashMap<String, LinkedHashMap<String, Any?>>()
        var tGrams = 0L; var tCost = 0.0; var tCostGrams = 0L; var tPrints = 0L; var tEntries = 0L
        var firstInRange: String? = null
        fun add(m: MutableMap<String, Any?>, k: String, v: Long) { m[k] = (m[k] as Long) + v }
        fun addD(m: MutableMap<String, Any?>, k: String, v: Double) { m[k] = (m[k] as Double) + v }
        for (r in rows) {
            val created = r.string("created_at")!!
            val k = created.take(7)
            val pm = perMonth[k] ?: continue
            val g = r.long("grams")!!; val cost = r.double("cost")
            val isPrint = if (r.string("source") == "print") 1L else 0L
            add(pm, "grams", g); add(pm, "prints", isPrint)
            tGrams += g; tPrints += isPrint; tEntries += 1
            if (cost != null) { addD(pm, "cost", cost); tCost += cost; tCostGrams += g }
            if (firstInRange == null || created < firstInRange) firstInRange = created
            val mat = (r.string("material") ?: "onbekend").trim()
            val m = perMat.getOrPut(mat.lowercase()) { linkedMapOf("material" to mat, "grams" to 0L, "cost" to 0.0) }
            add(m, "grams", g); addD(m, "cost", cost ?: 0.0)
            val fid = r.string("filament_id")
            if (fid != null && fid.isNotEmpty() && r["material"] != null) {
                val f = perFil.getOrPut(fid) { linkedMapOf("id" to fid, "name" to "${r.string("brand")} ${r.string("material")} ${r.string("color_name")}",
                    "color_hex" to r.string("color_hex"), "grams" to 0L, "cost" to 0.0, "first" to created) }
                add(f, "grams", g); addD(f, "cost", cost ?: 0.0)
                if (created < f["first"] as String) f["first"] = created
            }
        }
        val remaining = db.query("SELECT filament_id, SUM(remaining) AS rem FROM spools WHERE status != 'empty' GROUP BY filament_id")
            .associate { it.string("filament_id") to it.long("rem") }
        val filaments = perFil.values.sortedWith(compareBy({ -(it["grams"] as Long) }, { it["id"] as String })).take(TOP_FILAMENTS)
        val startDate = LocalDate.parse(start)
        for (f in filaments) {
            val since = maxOf(LocalDate.parse((f.remove("first") as String).take(10)), startDate)
            val days = ChronoUnit.DAYS.between(since, today)
            val weeks = maxOf(1.0, days / 7.0)
            f["rough"] = days < 14
            val perWeek = Py.round((f["grams"] as Long) / weeks, 1)
            f["per_week"] = perWeek
            val rem = remaining[f["id"]]
            f["remaining"] = rem
            f["weeks_left"] = if (rem != null && rem != 0L && perWeek > 0) Py.round(rem / perWeek, 1) else null
            f["cost"] = Py.money(f["cost"] as Double)
        }
        for (pm in perMonth.values) pm["cost"] = Py.money(pm["cost"] as Double)
        val materials = perMat.values.sortedWith(compareBy({ -(it["grams"] as Long) }, { (it["material"] as String).lowercase() }))
        for (m in materials) m["cost"] = Py.money(m["cost"] as Double)
        val totals = linkedMapOf<String, Any?>("grams" to tGrams, "cost" to Py.money(tCost), "cost_grams" to tCostGrams, "prints" to tPrints,
            "entries" to tEntries, "per_month" to Py.round(tGrams.toDouble() / months, 1))
        return linkedMapOf("months" to perMonth.values.toList(), "materials" to materials, "filaments" to filaments, "totals" to totals,
            "from" to start, "to" to today.toString(), "period_months" to months.toLong(), "first_usage" to first, "first_in_range" to firstInRange)
    }

    // ---------- today.py ----------
    const val RECENT_HOURS = 48L
    const val RECENT_MAX = 50L

    fun lowStock(db: Sql, low: Int, dryDays: Map<String, Int>, today: LocalDate): List<Map<String, Any?>> {
        val stock = Spools.stockMap(db, low, null, dryDays, today)
        val out = mutableListOf<LinkedHashMap<String, Any?>>()
        for (r in db.query("SELECT id, brand, material, color_name, color_hex FROM filaments WHERE archived = 0")) {
            val st = stock[r.string("id")] ?: continue
            var state = st["state"] as String
            val days = st["days_left"] as Long?
            if (state == "ok" && days != null && days <= Forecast.SOON_DAYS) state = "soon"
            if (state == "low" || state == "empty" || state == "soon") out += linkedMapOf(
                "filament_id" to r.string("id"), "name" to "${r.string("brand")} ${r.string("material")} ${r.string("color_name")}",
                "color_hex" to r.string("color_hex"), "state" to state, "remaining" to st["remaining"], "spools" to st["spools"],
                "days_left" to days)
        }
        val rank = mapOf("empty" to 0, "low" to 1, "soon" to 2)
        return out.sortedWith(compareBy({ rank[it["state"]] }, { it["remaining"] as Long }, { it["filament_id"] as String }))
    }

    fun recentUsage(db: Sql, nowUtc: java.time.OffsetDateTime): List<Map<String, Any?>> {
        val since = nl.filamentwiel.core.Clock.isoSeconds(nowUtc.minusHours(RECENT_HOURS))
        return db.query("SELECT u.id, u.filament_id, u.spool_id, u.grams, u.source, u.job, u.cost, u.created_at," +
            " f.brand, f.material, f.color_name, f.color_hex FROM usage u LEFT JOIN filaments f ON f.id = u.filament_id" +
            " WHERE u.created_at >= ? ORDER BY u.created_at DESC, u.id DESC LIMIT ?", since, RECENT_MAX).map { r ->
            linkedMapOf("id" to r["id"], "filament_id" to r["filament_id"], "spool_id" to r["spool_id"], "grams" to r["grams"],
                "source" to r["source"], "job" to r["job"], "cost" to r.double("cost"), "created_at" to r["created_at"],
                "name" to (if (!r.string("brand").isNullOrEmpty()) "${r.string("brand")} ${r.string("material")} ${r.string("color_name")}" else r["filament_id"]),
                "color_hex" to r["color_hex"])
        }
    }
}
