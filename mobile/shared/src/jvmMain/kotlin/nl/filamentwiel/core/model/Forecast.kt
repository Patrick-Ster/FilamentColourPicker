package nl.filamentwiel.core.model

import nl.filamentwiel.core.db.Sql
import java.time.LocalDate
import java.time.temporal.ChronoUnit

/** Port van app/forecast.py: wanneer is een filament op, op basis van het verbruik van de laatste 90 dagen. */
object Forecast {
    const val WINDOW_DAYS = 90L
    const val MIN_SPAN_DAYS = 14L
    const val MIN_ROWS = 2L
    const val MIN_GRAMS = 20L
    const val MAX_DAYS = 3650L
    const val SOON_DAYS = 14L

    /** Gram per dag per filament (alleen filamenten met genoeg verbruik). */
    fun rates(db: Sql, today: LocalDate, fid: String? = null): Map<String, Double> {
        val since = today.minusDays(WINDOW_DAYS).toString()
        var sql = "SELECT filament_id, SUM(grams) AS used, COUNT(*) AS n, MIN(created_at) AS first FROM usage" +
            " WHERE grams > 0 AND filament_id IS NOT NULL AND created_at >= ?"
        val args = mutableListOf<Any?>(since)
        if (fid != null) { sql += " AND filament_id = ?"; args += fid }
        sql += " GROUP BY filament_id"
        val out = LinkedHashMap<String, Double>()
        for (r in db.query(sql, *args.toTypedArray())) {
            val n = r.long("n") ?: 0
            val used = r.long("used") ?: 0
            if (n < MIN_ROWS || used < MIN_GRAMS) continue
            val first = try { LocalDate.parse((r.string("first") ?: continue).take(10)) } catch (e: Exception) { continue }
            val span = maxOf(MIN_SPAN_DAYS, ChronoUnit.DAYS.between(first, today))
            out[r.string("filament_id")!!] = used.toDouble() / span
        }
        return out
    }

    /** (dagen tot op, gram per week) of (null, null). */
    fun estimate(remaining: Long, rate: Double?): Pair<Long?, Long?> {
        if (rate == null || rate <= 0 || remaining <= 0) return null to null
        return minOf(MAX_DAYS, (remaining / rate).toLong()) to (rate * 7 + 0.5).toLong()
    }
}
