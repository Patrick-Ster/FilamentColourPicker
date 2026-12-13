package nl.filamentwiel.app

import org.json.JSONArray
import org.json.JSONObject
import java.time.OffsetDateTime
import java.time.format.DateTimeParseException

/**
 * Wat de widget en de meldingen nodig hebben uit GET /api/today, plus het verschil met de vorige keer.
 * Bewust zonder Android-klassen (behalve org.json), zodat de logica als gewone unit-test draait.
 */
object Today {
    /** De print die nu loopt (status 'printing'). Voortgang is een schatting: verstreken tijd / geschatte printtijd. */
    data class Job(
        val id: Long,
        val name: String,
        val printer: String?,
        val startedAt: Long?,   // epoch ms
        val estSeconds: Long?,
        val color: String?,     // #RRGGBB van het eerste filament
    ) {
        fun endsAt(): Long? = if (startedAt != null && estSeconds != null && estSeconds > 0) startedAt + estSeconds * 1000 else null

        /** 0..100, of null zonder schatting. */
        fun percent(now: Long): Int? {
            val end = endsAt() ?: return null
            val start = startedAt ?: return null
            val p = (now - start).toDouble() / (end - start)
            return (p.coerceIn(0.0, 1.0) * 100).toInt()
        }

        fun remainingMs(now: Long): Long? = endsAt()?.let { maxOf(0, it - now) }
    }

    data class Low(
        val id: String,
        val name: String,
        val color: String?,
        val state: String,      // low | empty | soon (genoeg, maar bij dit verbruik binnen twee weken op)
        val remaining: Double,  // gram
        val daysLeft: Long? = null,  // voorspelling uit /api/today
    ) {
        val empty get() = state == "empty"
    }

    data class Snapshot(
        val at: Long,
        val job: Job?,
        val low: List<Low>,
        val backup: String?,
        /** Print waarvoor "zou klaar moeten zijn" al gemeld is (gaat mee van snapshot naar snapshot). */
        val doneJob: Long? = null,
    )

    /** Wat er gemeld moet worden. */
    data class Events(
        val newLow: List<Low>,
        val backupProblem: String?,   // nieuw of veranderd probleem
        val backupResolved: Boolean,
        val jobDone: Job?,            // geschatte eindtijd net voorbij
    )

    fun parse(json: JSONObject, now: Long): Snapshot {
        val jobs = json.optJSONArray("jobs") ?: JSONArray()
        var job: Job? = null
        for (i in 0 until jobs.length()) {
            val j = jobs.optJSONObject(i) ?: continue
            if (j.optString("status") != "printing") continue
            val fil = j.optJSONArray("filaments")
            var color: String? = null
            if (fil != null) for (k in 0 until fil.length()) {
                color = fil.optJSONObject(k)?.str("color_hex")
                if (color != null) break
            }
            job = Job(
                id = j.optLong("id"),
                name = j.str("name") ?: "Print",
                printer = j.str("printer"),
                startedAt = j.str("started_at")?.let(::parseTime),
                estSeconds = if (j.isNull("est_seconds")) null else j.optLong("est_seconds").takeIf { it > 0 },
                color = color,
            )
            break
        }
        val lowArr = json.optJSONArray("low") ?: JSONArray()
        val low = (0 until lowArr.length()).mapNotNull { i ->
            val l = lowArr.optJSONObject(i) ?: return@mapNotNull null
            Low(
                id = l.str("filament_id") ?: return@mapNotNull null,
                name = l.str("name") ?: "",
                color = l.str("color_hex"),
                state = l.str("state") ?: "low",
                remaining = l.optDouble("remaining", 0.0).let { if (it.isNaN()) 0.0 else it },
                daysLeft = if (l.has("days_left") && !l.isNull("days_left")) l.optLong("days_left") else null,
            )
        }
        return Snapshot(now, job, low, json.str("backup"))
    }

    /**
     * Verschil met de vorige snapshot. De eerste keer (prev == null) geen voorraadmeldingen: dan zou elk
     * filament dat al bijna op is in één keer een melding geven. Een back-upprobleem meldt wel meteen.
     */
    fun diff(prev: Snapshot?, cur: Snapshot, now: Long): Events {
        val newLow = if (prev == null) emptyList() else {
            val before = prev.low.associateBy { it.id }
            cur.low.filter { l ->
                val b = before[l.id]
                b == null || (l.empty && !b.empty) || (l.state == "low" && b.state == "soon")
            }
        }
        val problem = cur.backup?.takeIf { it != prev?.backup }
        val resolved = prev?.backup != null && cur.backup == null
        val job = cur.job
        val done = if (job != null && job.endsAt() != null && now >= job.endsAt()!! && prev?.doneJob != job.id) job else null
        return Events(newLow, problem, resolved, done)
    }

    /** doneJob van de vorige snapshot meenemen, of de print die nu als klaar gemeld wordt. */
    fun carry(prev: Snapshot?, cur: Snapshot, events: Events): Snapshot =
        cur.copy(doneJob = events.jobDone?.id ?: prev?.doneJob?.takeIf { it == cur.job?.id })

    // ---------- tekst ----------

    /** "over ~10 dagen", "over ~3 weken" (zelfde afronding als leftText in stock.js); Engels met en = true. */
    fun leftText(days: Long, en: Boolean = false): String = when {
        days < 1 -> if (en) "within a day" else "binnen een dag"
        days < 14 -> if (en) "in ~$days day${if (days == 1L) "" else "s"}" else "over ~$days dag${if (days == 1L) "" else "en"}"
        days < 61 -> if (en) "in ~${Math.round(days / 7.0)} weeks" else "over ~${Math.round(days / 7.0)} weken"
        else -> if (en) "in ~${Math.round(days / 30.4)} months" else "over ~${Math.round(days / 30.4)} maanden"
    }

    /** "nog 1 u 12 min", "nog 8 min" ("1 h 12 min left"). */
    fun remainingText(ms: Long, en: Boolean = false): String {
        val min = (ms + 59_999) / 60_000
        return when {
            ms <= 0 -> if (en) "should be done by estimate" else "klaar volgens schatting"
            min < 60 -> if (en) "$min min left" else "nog $min min"
            else -> if (en) "${min / 60} h ${min % 60} min left" else "nog ${min / 60} u ${min % 60} min"
        }
    }

    /** "1:12" voor de widget. */
    fun clock(ms: Long): String {
        val min = (ms + 59_999) / 60_000
        return "${min / 60}:${(min % 60).toString().padStart(2, '0')}"
    }

    fun grams(g: Double, en: Boolean = false): String =
        if (g >= 1000) String.format(java.util.Locale.ROOT, "%.1f kg", g / 1000).let { if (en) it else it.replace('.', ',') } else "${g.toInt()} g"

    /** "Automatische back-up mislukt: map niet schrijfbaar" → titel + uitleg. */
    fun splitProblem(p: String): Pair<String, String?> {
        val i = p.indexOf(": ")
        return if (i > 0) p.substring(0, i) to p.substring(i + 2) else p to null
    }

    /** #RRGGBB → ARGB-int, of null. */
    fun argb(hex: String?): Int? {
        val h = hex?.trim()?.removePrefix("#") ?: return null
        if (h.length != 6) return null
        return h.toLongOrNull(16)?.let { (0xFF000000 or it).toInt() }
    }

    fun parseTime(s: String): Long? = try {
        OffsetDateTime.parse(s).toInstant().toEpochMilli()
    } catch (e: DateTimeParseException) {
        try { java.time.LocalDateTime.parse(s).toInstant(java.time.ZoneOffset.UTC).toEpochMilli() } catch (e: DateTimeParseException) { null }
    }

    // ---------- opslaan tussen twee keer ophalen ----------

    fun toJson(s: Snapshot): String = JSONObject()
        .put("at", s.at)
        .put("backup", s.backup ?: JSONObject.NULL)
        .put("doneJob", s.doneJob ?: JSONObject.NULL)
        .put("job", s.job?.let {
            JSONObject().put("id", it.id).put("name", it.name).put("printer", it.printer ?: JSONObject.NULL)
                .put("startedAt", it.startedAt ?: JSONObject.NULL).put("estSeconds", it.estSeconds ?: JSONObject.NULL)
                .put("color", it.color ?: JSONObject.NULL)
        } ?: JSONObject.NULL)
        .put("low", JSONArray(s.low.map {
            JSONObject().put("id", it.id).put("name", it.name).put("color", it.color ?: JSONObject.NULL)
                .put("state", it.state).put("remaining", it.remaining).put("daysLeft", it.daysLeft ?: JSONObject.NULL)
        }))
        .toString()

    fun fromJson(raw: String?): Snapshot? {
        if (raw.isNullOrEmpty()) return null
        return try {
            val o = JSONObject(raw)
            val j = o.optJSONObject("job")
            val low = o.optJSONArray("low") ?: JSONArray()
            Snapshot(
                at = o.optLong("at"),
                job = j?.let {
                    Job(it.optLong("id"), it.optString("name"), it.str("printer"),
                        if (it.isNull("startedAt")) null else it.optLong("startedAt"),
                        if (it.isNull("estSeconds")) null else it.optLong("estSeconds"), it.str("color"))
                },
                low = (0 until low.length()).map { i ->
                    val l = low.getJSONObject(i)
                    Low(l.optString("id"), l.optString("name"), l.str("color"), l.optString("state"), l.optDouble("remaining", 0.0),
                        if (l.has("daysLeft") && !l.isNull("daysLeft")) l.optLong("daysLeft") else null)
                },
                backup = o.str("backup"),
                doneJob = if (o.isNull("doneJob")) null else o.optLong("doneJob"),
            )
        } catch (e: Exception) {
            null
        }
    }

    private fun JSONObject.str(key: String): String? = if (isNull(key)) null else optString(key).takeIf { it.isNotEmpty() }
}
