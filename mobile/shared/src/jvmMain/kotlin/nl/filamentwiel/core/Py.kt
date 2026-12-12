package nl.filamentwiel.core

import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

/**
 * Kleine hulpmiddelen die het gedrag van Python nadoen waar de server erop leunt: afronden (banker's
 * rounding), money() met ROUND_HALF_UP, isoformat-tijden en casefold. Zo geven server en app dezelfde
 * getallen en teksten.
 */
object Py {
    /** round(x): halverwege naar het even getal, zoals Python. */
    fun round(x: Double): Long = Math.rint(x).toLong()

    /** round(x, n): op de exacte binaire waarde, halverwege naar even (zoals Python). */
    fun round(x: Double, n: Int): Double {
        if (x.isNaN() || x.isInfinite()) return x
        return BigDecimal(x).setScale(n, RoundingMode.HALF_EVEN).toDouble()
    }

    /** spools.money: op centen, halverwege naar boven, uitgaande van repr(v). */
    fun money(v: Double): Double = BigDecimal(repr(v)).setScale(2, RoundingMode.HALF_UP).toDouble()

    /** Kortste weergave van een double, zoals Python's repr (voor gewone waarden). */
    fun repr(v: Double): String = v.toString().let { s -> if (s.contains('E')) BigDecimal(v).toPlainString() else s }

    fun casefold(s: String): String = s.lowercase()

    /** f"{v:g}"-achtig voor nozzlematen: 0.60 → 0.6, 1.0 → 1. */
    fun g(v: Double): String {
        if (v == Math.floor(v) && !v.isInfinite() && kotlin.math.abs(v) < 1e15) return v.toLong().toString()
        return BigDecimal(v.toString()).stripTrailingZeros().toPlainString()
    }

    /** str(v) zoals Python: None, True, 1.0, 'tekst' zonder aanhalingstekens. */
    fun str(v: Any?): String = when (v) {
        null -> "None"
        is Boolean -> if (v) "True" else "False"
        is Double -> nl.filamentwiel.core.model.PyJson.num(v).let { if (it == "Infinity") "inf" else if (it == "-Infinity") "-inf" else if (it == "NaN") "nan" else it }
        is Float -> str(v.toDouble())
        is List<*> -> v.joinToString(", ", "[", "]") { reprAny(it) }
        is Map<*, *> -> v.entries.joinToString(", ", "{", "}") { reprAny(it.key) + ": " + reprAny(it.value) }
        else -> v.toString()
    }

    /** repr(v) zoals Python ('tekst' tussen enkele aanhalingstekens). */
    fun reprAny(v: Any?): String = when (v) {
        is String -> if ('\'' in v && '"' !in v) "\"" + v.replace("\\", "\\\\") + "\"" else "'" + v.replace("\\", "\\\\").replace("'", "\\'") + "'"
        else -> str(v)
    }

    /** "{:.2f}" */
    fun f2(v: Double): String = BigDecimal(v).setScale(2, RoundingMode.HALF_EVEN).toPlainString()
}

/** Tijd, vervangbaar in tests. `zone` is de lokale tijdzone (server: van de container; app: van de telefoon). */
open class Clock(val zone: ZoneId = ZoneId.systemDefault()) {
    open fun instant(): Instant = Instant.now()

    /** dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds") → 2026-12-12T10:00:00+00:00 */
    fun nowIso(): String = isoSeconds(instant().atOffset(ZoneOffset.UTC))

    /** dt.datetime.now().astimezone().isoformat(timespec="seconds") */
    fun localNowIso(): String = isoSeconds(instant().atZone(zone).toOffsetDateTime())

    fun localNow(): ZonedDateTime = instant().atZone(zone)

    fun today(): LocalDate = instant().atZone(zone).toLocalDate()

    companion object {
        private val FMT = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss")
        fun isoSeconds(t: OffsetDateTime): String {
            val off = t.offset.totalSeconds
            val sign = if (off < 0) "-" else "+"
            val a = kotlin.math.abs(off)
            return FMT.format(t.truncatedTo(ChronoUnit.SECONDS)) + sign +
                (a / 3600).toString().padStart(2, '0') + ":" + (a % 3600 / 60).toString().padStart(2, '0')
        }

        /** datetime.fromisoformat voor wat de app zelf schrijft (met of zonder offset). */
        fun parse(s: String, zone: ZoneId): OffsetDateTime? = try {
            OffsetDateTime.parse(s)
        } catch (e: Exception) {
            try { java.time.LocalDateTime.parse(s).atZone(zone).toOffsetDateTime() } catch (e: Exception) { null }
        }
    }
}

/** Datum uit "YYYY-MM-DD…" (eerste 10 tekens), of null. */
fun isoDate(v: Any?): LocalDate? {
    val s = v?.toString() ?: return null
    if (s.length < 10) return null
    return try { LocalDate.parse(s.substring(0, 10)) } catch (e: Exception) { null }
}
