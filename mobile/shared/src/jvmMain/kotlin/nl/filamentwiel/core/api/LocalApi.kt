package nl.filamentwiel.core.api

import kotlinx.serialization.json.JsonElement
import nl.filamentwiel.core.Clock
import nl.filamentwiel.core.Py
import nl.filamentwiel.core.db.Sql
import nl.filamentwiel.core.model.Backup
import nl.filamentwiel.core.model.Bambu
import nl.filamentwiel.core.model.Prefs
import nl.filamentwiel.core.model.Shopping
import nl.filamentwiel.core.model.Advice
import nl.filamentwiel.core.model.Colors
import nl.filamentwiel.core.model.Drying
import nl.filamentwiel.core.model.Filaments
import nl.filamentwiel.core.model.History
import nl.filamentwiel.core.model.Ids
import nl.filamentwiel.core.model.Jobs
import nl.filamentwiel.core.model.Labels
import nl.filamentwiel.core.model.PyJson
import nl.filamentwiel.core.model.Slicer
import nl.filamentwiel.core.model.SlicerTypes
import nl.filamentwiel.core.model.Spools
import nl.filamentwiel.core.model.Stats
import nl.filamentwiel.core.model.Tags
import nl.filamentwiel.core.model.Transfer
import nl.filamentwiel.core.model.Variants
import nl.filamentwiel.core.sync.Outbox
import java.io.File
import java.time.LocalDate

/** Instellingen die op de server uit omgevingsvariabelen komen; in de app uit de app-instellingen. */
data class Settings(
    val appVersion: String,
    val dataDir: File = File(System.getProperty("java.io.tmpdir"), "filament-wiel"),
    val backupDir: File? = null,
    val lowStock: Int = Spools.DEFAULT_LOW_STOCK,
    val defaultNozzle: String = Variants.DEFAULT_NOZZLE,
    val dryDays: Map<String, Int> = Drying.DEFAULT_DAYS,
    val backupKeep: Int = 14,
    val backupHour: Int = 3,
    val publicUrl: String? = null,
    /** Naam in het logboek ("wie"): op de server de ingelogde gebruiker of "thuisnetwerk". */
    val user: String = "thuisnetwerk",
    val build: String? = null,
    /** "local" in de app, null in de testserver (dan zoals de server). */
    val mode: String? = "local",
) {
    val backups: File get() = backupDir ?: File(dataDir, "backups")
    val photosDir: File get() = File(dataDir, "photos")

    companion object {
        val DEFAULT_DRY_DAYS: Map<String, Int> = Drying.DEFAULT_DAYS
    }
}

/** 422 zoals FastAPI bij ongeldige invoer: detail is een lijst fouten met loc ["body"|"query"|"path", …]. */
class ApiValidation(val detail: List<JsonElement>) : Exception("422")

/**
 * De API van de server (app/main.py), maar dan lokaal: dezelfde paden, dezelfde JSON en dezelfde
 * foutteksten, zodat de webapp niet merkt of hij met de server of met de app praat. Elke aanroep loopt
 * in één databasetransactie (behalve back-ups, import en terugzetten, die zelf transacties openen).
 * Niet gelijktijdig aanroepen: de platformlaag gebruikt één achtergrondthread.
 */
class LocalApi(
    internal val db: Sql,
    val settings: Settings,
    internal val clock: Clock = Clock(),
    /** Opent een los databasebestand zonder WAL (voor back-ups). */
    private val openFile: (String) -> Sql = { error("Geen bestandstoegang") },
    private val photos: PhotoProcessor = PhotoProcessor { throw PhotoError("Foto's verwerken kan hier niet") },
    /** Alleen in de offline kopie van de server: wijzigingen komen hier in de wachtrij. */
    val outbox: Outbox? = null,
) {
    val hub = Hub()
    private val pending = mutableListOf<Map<String, Any?>>()
    private val router = Router().apply { routes() }
    val backup = Backup(db, openFile, settings.photosDir, settings.backups, settings.appVersion, { clock.localNow() })

    /** Routes die zelf transacties beheren (back-ups maken/terugzetten, import). */
    private val noTx = listOf(Regex("^/api/backups(/.*)?$"), Regex("^/api/import$"))

    fun handle(req: ApiRequest): ApiResponse {
        if (outbox != null && req.method != "GET" && Outbox.BLOCKED.matches(req.path)) {
            return ApiResponse.json(obj("detail" to "In de offline kopie kan dit niet: back-ups staan op de server"), 409)
        }
        val resp = try {
            if (noTx.any { it.matches(req.path) }) router.dispatch(req) else db.transaction { router.dispatch(req) }
        } catch (e: ApiError) {
            pending.clear()
            ApiResponse.json(obj("detail" to e.detail), e.status)
        } catch (e: ApiValidation) {
            pending.clear()
            ApiResponse.json(obj("detail" to e.detail), 422)
        } catch (e: Exception) {
            pending.clear()
            ApiResponse.json(obj("detail" to "Interne fout: ${e.message ?: e::class.simpleName}"), 500)
        }
        // Pas na de commit doorgeven, zoals de server (die publiceert na het sluiten van de verbinding).
        val events = pending.toList(); pending.clear()
        events.forEach(hub::publish)
        outbox?.record(req, resp)
        return resp
    }

    private fun publish(event: Map<String, Any?>) { pending += event }

    // ---------- hulp ----------
    private fun now() = clock.nowIso()

    /** Instellingen zoals ze nu gelden (standaard + Meer → Instellingen), zie app/prefs.py. */
    fun pref(): Prefs.Values = Prefs.load(db, settings)
    private fun today(): LocalDate = clock.today()
    private fun who() = settings.user

    private fun json(v: Any?, status: Int = 200) = ApiResponse.json(plainToJson(v), status)

    private fun parseBody(req: ApiRequest): Any? {
        val raw = req.body?.decodeToString().orEmpty()
        if (raw.isEmpty()) return MISSING
        return try { Model.plain(JSON.parseToJsonElement(raw)) } catch (e: Exception) {
            throw ApiValidation(listOf(ErrorItem("json_invalid", listOf("body", 0), "JSON decode error", emptyMap<String, Any?>(),
                mapOf("error" to "Expecting value")).toJson()))
        }
    }

    private object MISSING

    /** Body valideren met een model; fouten → 422 met loc ["body", …]. */
    private fun body(req: ApiRequest, model: Model): MutableMap<String, Any?> {
        val raw = parseBody(req)
        if (raw === MISSING) throw ApiValidation(listOf(ErrorItem("missing", listOf("body"), "Field required", null).toJson()))
        return validate(model, raw)
    }

    private fun optBody(req: ApiRequest, model: Model): MutableMap<String, Any?>? {
        val raw = parseBody(req)
        if (raw === MISSING || raw == null) return null
        return validate(model, raw)
    }

    private fun validate(model: Model, raw: Any?) = try { model.validatePlain(raw) } catch (e: ValidationException) {
        throw ApiValidation(e.errors.map { it.toJson(listOf("body")) })
    }

    private fun queryError(where: String, e: ValidationException): Nothing = throw ApiValidation(e.errors.map { it.toJson(listOf(where)) })

    private fun qInt(req: ApiRequest, name: String, default: Long?): Long? {
        val v = req.q(name) ?: return default
        return try { Model.int(v, listOf(name)) } catch (e: ValidationException) { queryError("query", e) }
    }

    private fun qFloat(req: ApiRequest, name: String): Double? {
        val v = req.q(name) ?: return null
        return try { Model.float(v, listOf(name)) } catch (e: ValidationException) { queryError("query", e) }
    }

    private fun qBool(req: ApiRequest, name: String, default: Boolean): Boolean {
        val v = req.q(name) ?: return default
        return try { Model.bool(v, listOf(name)) } catch (e: ValidationException) { queryError("query", e) }
    }

    private fun qLiteral(req: ApiRequest, name: String, allowed: List<String>, default: String): String {
        val v = req.q(name) ?: return default
        if (v in allowed) return v
        val expected = allowed.map { "'$it'" }.let { it.dropLast(1).joinToString(", ") + " or " + it.last() }
        throw ApiValidation(listOf(ErrorItem("literal_error", listOf("query", name), "Input should be $expected", v, mapOf("expected" to expected)).toJson()))
    }

    private fun qRequired(req: ApiRequest, name: String): String = req.q(name)
        ?: throw ApiValidation(listOf(ErrorItem("missing", listOf("query", name), "Field required", null).toJson()))

    private fun pathInt(req: ApiRequest, name: String): Long = try { Model.int(req.param(name), listOf(name)) } catch (e: ValidationException) {
        throw ApiValidation(listOf(ErrorItem("int_parsing", listOf("path", name), "Input should be a valid integer, unable to parse string as an integer", req.param(name)).toJson()))
    }

    private fun upload(req: ApiRequest, field: String = "file"): Upload = req.form()[field]
        ?: throw ApiValidation(listOf(ErrorItem("missing", listOf("body", field), "Field required", null).toJson()))

    private fun download(body: ByteArray, contentType: String, disposition: String) =
        ApiResponse(200, body, contentType, mapOf("Content-Disposition" to disposition, "Cache-Control" to "no-store"))

    private fun resolveId(raw: String): String = Ids.normalize(raw) ?: throw ApiError(404, "Geen filament met dit ID")

    internal fun fetch(fid: String): LinkedHashMap<String, Any?>? {
        val row = db.one("SELECT * FROM filaments WHERE id = ?", fid) ?: return null
        return Filaments.out(row, Spools.stockMap(db, pref().lowStock, fid, pref().dryDays, today())[fid], Variants.map(db, fid)[fid])
    }

    private fun requireFilament(raw: String): String {
        val fid = resolveId(raw)
        if (db.one("SELECT 1 FROM filaments WHERE id = ?", fid) == null) throw ApiError(404, "Geen filament met dit ID")
        return fid
    }

    /** Hoogste nummer + 1 (ook gearchiveerde tellen mee), zodat een ID niet opnieuw wordt uitgegeven. */
    internal fun nextId(): String {
        val max = (db.scalar("SELECT MAX(CAST(substr(id, 2) AS INTEGER)) FROM filaments") as? Number)?.toInt() ?: 0
        val n = max + 1
        if (n > 999) throw ApiError(409, "Alle ID's tot F999 zijn in gebruik")
        return Ids.format(n)
    }

    private fun insertFilament(values: Map<String, Any?>) {
        val cols = Filaments.COLUMNS
        db.exec("INSERT INTO filaments (${cols.joinToString(", ")}) VALUES (${cols.joinToString(", ") { "?" }})", *cols.map { values[it] }.toTypedArray())
    }

    private fun updateFilament(values: Map<String, Any?>, oldId: String) {
        val cols = Filaments.COLUMNS.filter { it != "photo" && it != "created_at" }
        db.exec("UPDATE filaments SET ${cols.joinToString(", ") { "$it = ?" }} WHERE id = ?", *(cols.map { values[it] } + oldId).toTypedArray())
    }

    private fun label(f: Map<String, Any?>) = History.labelOf(f)

    // ---------- spools ----------
    private fun fetchSpool(sid: Long): Map<String, Any?> =
        db.one("SELECT * FROM spools WHERE id = ?", sid)?.toMap() ?: throw ApiError(404, "Geen spool met dit nummer")

    private fun materialOf(fid: String): String = db.one("SELECT material FROM filaments WHERE id = ?", fid)?.string("material") ?: ""

    private fun spoolOut(sid: Long): LinkedHashMap<String, Any?> {
        val row = fetchSpool(sid)
        return Spools.out(row, materialOf(row["filament_id"] as String), pref().dryDays, today())
    }

    private fun updateSpool(sid: Long, changes: Map<String, Any?>) {
        val c = LinkedHashMap(changes).apply { put("updated_at", now()) }
        db.exec("UPDATE spools SET ${c.keys.joinToString(", ") { "$it = ?" }} WHERE id = ?", *(c.values + sid).toTypedArray())
    }

    private fun logUsage(spool: Map<String, Any?>, grams: Long, source: String, job: String? = null): Double? {
        if (grams <= 0) return null
        val cost = Spools.costOf(spool, grams.toDouble())
        db.exec("INSERT INTO usage (spool_id, filament_id, grams, source, job, cost, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            spool["id"], spool["filament_id"], grams, source, job, cost, now())
        return cost
    }

    private fun consume(current: Map<String, Any?>, remaining: Long): Map<String, Any?> {
        val changes = Spools.afterChange(current, remaining, today())
        if (changes["status"] == "empty") { changes["printer"] = null; changes["slot"] = null }
        updateSpool((current["id"] as Number).toLong(), changes)
        return changes
    }

    private fun long(v: Any?) = (v as Number).toLong()

    // ---------- printopdrachten ----------
    private fun jobOut(jid: Long): LinkedHashMap<String, Any?> {
        val row = db.one("SELECT * FROM jobs WHERE id = ?", jid) ?: throw ApiError(404, "Geen printopdracht met dit nummer")
        val fil = db.query("SELECT jf.*, f.brand, f.material, f.color_name, f.color_hex FROM job_filaments jf" +
            " LEFT JOIN filaments f ON f.id = jf.filament_id WHERE jf.job_id = ? ORDER BY jf.idx", jid)
        val out = LinkedHashMap(row.toMap())
        out["filaments"] = fil.map { r ->
            linkedMapOf("idx" to r["idx"], "profile" to r["profile"], "filament_id" to r["filament_id"], "grams" to r.double("grams"),
                "name" to (if (!r.string("brand").isNullOrEmpty()) "${r.string("brand")} ${r.string("material")} ${r.string("color_name")}" else null),
                "color_hex" to r["color_hex"], "spool_id" to r["spool_id"], "used" to r["used"])
        }
        out["grams"] = Py.round(fil.sumOf { it.double("grams") ?: 0.0 }, 2)
        out["unmatched"] = fil.count { it.string("brand").isNullOrEmpty() }.toLong()
        return out
    }

    private fun existingIds(ids: List<String?>): Set<String> {
        val list = ids.filterNotNull().filter { it.isNotEmpty() }
        if (list.isEmpty()) return emptySet()
        return db.query("SELECT id FROM filaments WHERE id IN (${list.joinToString(",") { "?" }})", *list.toTypedArray()).map { it.string("id")!! }.toSet()
    }

    private fun matchProfiles(slots: List<MutableMap<String, Any?>>) {
        val todo = slots.filter { it["filament_id"] == null && !(it["profile"] as String?).isNullOrEmpty() }
        if (todo.isEmpty()) return
        val byName = LinkedHashMap<String, String>()
        for (r in db.query("SELECT id, slicer_profile FROM filaments WHERE slicer_profile IS NOT NULL AND slicer_profile != '' ORDER BY archived, id")) {
            byName.putIfAbsent(Py.casefold(r.string("slicer_profile")!!.trim()), r.string("id")!!)
        }
        val suffix = Regex("""\s+\d\.\d{1,2}(\s*mm)?$""")
        for (s in todo) {
            val name = Py.casefold((s["profile"] as String).trim())
            s["filament_id"] = byName[name] ?: byName[suffix.replace(name, "")]
        }
    }

    private fun pickJob(printer: String?, states: List<String>): LinkedHashMap<String, Any?> {
        var sql = "SELECT id FROM jobs WHERE status IN (${states.joinToString(",") { "?" }})"
        val args = states.toMutableList<Any?>()
        if (printer != null) { sql += " AND (printer IS NULL OR printer = ? COLLATE NOCASE)"; args += printer }
        sql += " ORDER BY status = 'printing' DESC, (printer IS NOT NULL) DESC, created_at DESC, id DESC LIMIT 1"
        val row = db.one(sql, *args.toTypedArray()) ?: throw ApiError(404,
            "Geen geplande print${if (printer != null) " voor $printer" else ""}: slice eerst met het nabewerkingsscript")
        return jobOut(row.long("id")!!)
    }

    private fun startJob(job: Map<String, Any?>, printer: String?): LinkedHashMap<String, Any?> {
        if (job["status"] !in listOf("planned", "printing")) throw ApiError(409, "Deze print is al afgerond")
        db.exec("UPDATE jobs SET status = 'printing', started_at = COALESCE(started_at, ?), printer = COALESCE(printer, ?) WHERE id = ?", now(), printer, job["id"])
        return jobOut(long(job["id"]))
    }

    private fun spoolForJob(fid: String, printer: String?): Map<String, Any?>? = db.one(
        "SELECT * FROM spools WHERE filament_id = ? AND status <> 'empty'" +
            " ORDER BY (printer IS NOT NULL AND printer = ? COLLATE NOCASE) DESC, printer IS NULL," +
            " CASE status WHEN 'open' THEN 0 ELSE 1 END, id LIMIT 1", fid, printer ?: "")?.toMap()

    private fun finishJob(job: Map<String, Any?>, fraction: Double): LinkedHashMap<String, Any?> {
        if (job["status"] !in listOf("planned", "printing")) throw ApiError(409, "Deze print is al afgerond")
        val used = mutableListOf<Map<String, Any?>>(); val missing = mutableListOf<Map<String, Any?>>()
        @Suppress("UNCHECKED_CAST")
        for (f in job["filaments"] as List<Map<String, Any?>>) {
            val grams = Py.round((f["grams"] as Double) * fraction)
            if (grams <= 0) continue
            val fid = f["filament_id"] as String?
            if (fid.isNullOrEmpty()) { missing += linkedMapOf("idx" to f["idx"], "profile" to f["profile"], "grams" to grams, "reason" to "geen filament gekozen"); continue }
            val sp = spoolForJob(fid, job["printer"] as String?)
            if (sp == null) { missing += linkedMapOf("idx" to f["idx"], "filament_id" to fid, "grams" to grams, "reason" to "geen spool met voorraad"); continue }
            val changes = consume(sp, long(sp["remaining"]) - grams)
            val took = long(sp["remaining"]) - long(changes["remaining"])
            val cost = logUsage(sp, took, "print", job["name"] as String?)
            db.exec("UPDATE job_filaments SET spool_id = ?, used = ? WHERE job_id = ? AND idx = ?", sp["id"], took, job["id"], f["idx"])
            used += linkedMapOf("idx" to f["idx"], "filament_id" to fid, "spool_id" to sp["id"], "grams" to took,
                "remaining" to changes["remaining"], "cost" to cost, "short" to grams - took)
        }
        db.exec("UPDATE jobs SET status = ?, fraction = ?, finished_at = ? WHERE id = ?", if (fraction > 0) "done" else "cancelled", fraction, now(), job["id"])
        return linkedMapOf("job" to jobOut(long(job["id"])), "used" to used, "missing" to missing)
    }

    // ---------- tags ----------
    private fun putTag(uid: String, fid: String?, sid: Long?, now: String, trayUid: String? = null) {
        db.exec("INSERT INTO tags (uid, filament_id, spool_id, created_at, tray_uid) VALUES (?, ?, ?, ?, ?)" +
            " ON CONFLICT (uid) DO UPDATE SET filament_id = excluded.filament_id, spool_id = excluded.spool_id," +
            " tray_uid = COALESCE(excluded.tray_uid, tags.tray_uid)", uid, fid, sid, now, trayUid)
    }

    private fun cleanUid(raw: String): String = try { Tags.normalizeUid(raw) } catch (e: Tags.BadUid) { throw ApiError(422, e.message!!) }

    private fun tagOr404(uid: String) = Tags.resolve(db, uid) ?: throw ApiError(404, "Onbekende tag")

    private fun bambuSuggestions(info: Bambu.Info): List<Map<String, Any?>> {
        val hex = info.colorHex ?: return emptyList()
        val want = SlicerTypes.materialType(info.prefill()["material"] as String?).first
        val out = mutableListOf<LinkedHashMap<String, Any?>>()
        for (r in db.query("SELECT id, brand, material, color_name, color_hex FROM filaments WHERE archived = 0")) {
            if (SlicerTypes.materialType(r.string("material")).first != want) continue
            val de = Colors.distance(hex, r.string("color_hex")!!)
            if (de < 10) out += linkedMapOf("id" to r["id"], "name" to "${r.string("brand")} ${r.string("material")} ${r.string("color_name")}",
                "color_hex" to r["color_hex"], "delta_e" to Py.round(de, 1), "label" to Colors.matchLabel(de),
                "_bambu" to ("bambu" in r.string("brand")!!.lowercase()))
        }
        return out.sortedWith(compareBy({ it["_bambu"] != true }, { it["delta_e"] as Double })).take(3).map { it.filterKeys { k -> k != "_bambu" } }
    }

    // ---------- export ----------
    private fun allSpools(): Map<String, List<Map<String, Any?>>> {
        val spoolTags = LinkedHashMap<Long, MutableList<String>>()
        for (t in db.query("SELECT uid, spool_id FROM tags WHERE spool_id IS NOT NULL ORDER BY uid")) spoolTags.getOrPut(t.long("spool_id")!!) { mutableListOf() } += t.string("uid")!!
        val out = LinkedHashMap<String, MutableList<Map<String, Any?>>>()
        for (r in db.query("SELECT * FROM spools ORDER BY filament_id, ${Spools.ORDER}")) {
            val row = LinkedHashMap<String, Any?>()
            for (k in Spools.FIELDS) row[k] = r[k]
            row[Transfer.TAGS_KEY] = spoolTags[r.long("id")] ?: emptyList<String>()
            out.getOrPut(r.string("filament_id")!!) { mutableListOf() } += row
        }
        return out
    }

    private fun allFilamentTags(): Map<String, List<String>> {
        val out = LinkedHashMap<String, MutableList<String>>()
        for (t in db.query("SELECT uid, filament_id FROM tags WHERE filament_id IS NOT NULL ORDER BY uid")) out.getOrPut(t.string("filament_id")!!) { mutableListOf() } += t.string("uid")!!
        return out
    }

    private fun allFilamentsPlain(): List<LinkedHashMap<String, Any?>> {
        val vmap = Variants.map(db)
        return db.query("SELECT * FROM filaments ORDER BY id").map { Filaments.out(it, null, vmap[it.string("id")]) }
    }

    private fun cleanNozzle(raw: String?): String? {
        if (raw == null || raw.isBlank()) return null
        return try { Variants.normalizeNozzle(raw) } catch (e: ValueErr) { throw ApiError(422, e.message!!) }
    }

    private fun upsertVariant(row: Map<String, Any?>) {
        val cols = row.keys.toList()
        val sets = cols.filter { it != "filament_id" && it != "nozzle" }.joinToString(", ") { "$it = excluded.$it" }
        db.exec("INSERT INTO variants (${cols.joinToString(", ")}) VALUES (${cols.joinToString(", ") { "?" }})" +
            " ON CONFLICT (filament_id, nozzle) DO UPDATE SET $sets", *row.values.toTypedArray())
    }

    private fun photoRemove(name: String?) {
        if (name.isNullOrEmpty()) return
        val n = File(name).name
        if (Backup.PHOTO_RE.matches(n)) File(settings.photosDir, n).delete()
    }

    // ---------- frontendpagina's ----------
    private fun ownUrl(req: ApiRequest): String {
        req.origin?.let { return it.trimEnd('/') }
        val proto = (req.headers["x-forwarded-proto"] ?: "http").split(",")[0].trim()
        val host = req.headers["x-forwarded-host"] ?: req.headers["host"] ?: "localhost"
        return "${if (proto == "https") "https" else "http"}://${host.split(",")[0].trim()}"
    }

    // =====================================================================
    private fun Router.routes() {
        get("/api/session") {
            val m = linkedMapOf<String, Any?>("user" to null, "version" to settings.appVersion, "build" to settings.build,
                "default_nozzle" to pref().defaultNozzle, "dry_days" to pref().dryDays)
            if (settings.mode != null) m["mode"] = settings.mode
            json(m)
        }
        get("/api/settings") { json(Prefs.out(db, settings)) }
        // Offline kopie: hoeveel wijzigingen wachten, wat niet lukte, wanneer bijgewerkt.
        get("/api/sync/status") {
            val o = outbox ?: throw ApiError(404, "Not Found")
            json(linkedMapOf("pending" to o.count.toLong(), "problems" to o.problems(), "pulled_at" to o.meta("pulled_at"),
                "last_error" to o.meta("last_error")))
        }
        delete("/api/sync/problems") {
            (outbox ?: throw ApiError(404, "Not Found")).clearProblems()
            ApiResponse.noContent()
        }
        put("/api/settings") { req ->
            val raw = parseBody(req)
            if (raw === MISSING) throw ApiValidation(listOf(ErrorItem("missing", listOf("body"), "Field required", null).toJson()))
            val data = validate(Prefs.IN, raw)
            val given = (raw as? Map<*, *>)?.keys?.map { it.toString() }?.toSet() ?: emptySet()
            val changes = LinkedHashMap<String, Any?>()
            for (k in Prefs.KEYS) if (k in given) changes[k] = data[k]
            val nozzle = changes["default_nozzle"] as String?
            if (!nozzle.isNullOrEmpty() && nozzle != pref().defaultNozzle) {
                val n = (db.scalar("SELECT COUNT(*) FROM variants WHERE nozzle = ?", nozzle) as Number).toLong()
                if (n > 0) throw ApiError(409, "Er zijn nog $n filament(en) met eigen waarden voor $nozzle. " +
                    "Verwijder die varianten eerst, of kies een andere standaardnozzle.")
            }
            Prefs.save(db, changes, settings, now())
            json(Prefs.out(db, settings))
        }
        get("/healthz") { json(linkedMapOf("status" to "ok", "version" to settings.appVersion, "build" to settings.build)) }
        get("/api/next-id") { json(mapOf("id" to nextId())) }

        // ---------- filamenten ----------
        get("/api/filaments") { req ->
            val material = req.q("material")
            val q = req.q("q")
            val archived = qLiteral(req, "archived", listOf("false", "true", "all"), "false")
            val sort = qLiteral(req, "sort", listOf("id", "hue"), "id")
            val where = mutableListOf<String>(); val params = mutableListOf<Any?>()
            if (!material.isNullOrEmpty()) { where += "material = ? COLLATE NOCASE"; params += material.trim() }
            if (archived == "false") where += "archived = 0" else if (archived == "true") where += "archived = 1"
            if (q != null && q.isNotBlank()) {
                val clauses = mutableListOf<String>(); val tp = mutableListOf<Any?>()
                for (term in q.trim().split(Regex("\\s+"))) {
                    clauses += "(id LIKE ? OR brand LIKE ? OR material LIKE ? OR color_name LIKE ? OR slicer_profile LIKE ? OR notes LIKE ?)"
                    repeat(6) { tp += "%$term%" }
                }
                var clause = clauses.joinToString(" AND ")
                Ids.normalize(q)?.let { clause = "id = ? OR ($clause)"; tp.add(0, it) }
                where += "($clause)"; params.addAll(tp)
            }
            var sql = "SELECT * FROM filaments"
            if (where.isNotEmpty()) sql += " WHERE " + where.joinToString(" AND ")
            sql += " ORDER BY id"
            val stock = Spools.stockMap(db, pref().lowStock, null, pref().dryDays, today())
            val vmap = Variants.map(db)
            var rows = db.query(sql, *params.toTypedArray()).map { Filaments.out(it, stock[it.string("id")], vmap[it.string("id")]) }
            if (sort == "hue") rows = rows.sortedWith(Comparator { a, b ->
                val ka = Colors.wheelKey(a["color_hex"] as String); val kb = Colors.wheelKey(b["color_hex"] as String)
                compareValuesBy(ka, kb, { it.first }, { it.second }, { it.third }).takeIf { it != 0 } ?: (a["id"] as String).compareTo(b["id"] as String)
            })
            json(rows)
        }
        get("/api/filaments/{fid}") { req -> json(fetch(resolveId(req.param("fid"))) ?: throw ApiError(404, "Geen filament met dit ID")) }
        post("/api/filaments") { req ->
            val data = body(req, Filaments.IN)
            val fid = data["id"] as String? ?: nextId()
            if (fetch(fid) != null) throw ApiError(409, "ID $fid bestaat al")
            val values = Filaments.rowValues(data, fid)
            values["photo"] = null
            values["created_at"] = now(); values["updated_at"] = values["created_at"]
            insertFilament(values)
            val created = fetch(fid)!!
            History.record(db, now(), fid, label(created), "create", emptyMap(), emptyMap(), who())
            json(created, 201)
        }
        put("/api/filaments/{fid}") { req ->
            val fid = resolveId(req.param("fid"))
            val data = body(req, Filaments.IN)
            val newId = data["id"] as String? ?: fid
            val existing = fetch(fid) ?: throw ApiError(404, "Geen filament met dit ID")
            if (newId != fid && fetch(newId) != null) throw ApiError(409, "ID $newId bestaat al")
            val values = Filaments.rowValues(data, newId)
            values["updated_at"] = now()
            updateFilament(values, fid)
            val updated = fetch(newId)!!
            val (before, after) = History.diff(existing, updated)
            if (newId != fid) { before["id"] = fid; after["id"] = newId }
            History.record(db, now(), newId, label(updated), "update", before, after, who())
            json(updated)
        }
        delete("/api/filaments/{fid}") { req ->
            val fid = resolveId(req.param("fid"))
            val existing = fetch(fid) ?: throw ApiError(404, "Geen filament met dit ID")
            db.exec("DELETE FROM filaments WHERE id = ?", fid)
            History.record(db, now(), null, label(existing), "delete", emptyMap(), emptyMap(), who())
            photoRemove(existing["photo"] as String?)
            ApiResponse.noContent()
        }

        // ---------- spools ----------
        get("/api/filaments/{fid}/spools") { req ->
            val fid = requireFilament(req.param("fid"))
            val material = materialOf(fid)
            json(db.query("SELECT * FROM spools WHERE filament_id = ? ORDER BY ${Spools.ORDER}", fid).map { Spools.out(it.toMap(), material, pref().dryDays, today()) })
        }
        post("/api/filaments/{fid}/spools") { req ->
            val fid = requireFilament(req.param("fid"))
            val data = body(req, Spools.IN)
            val values = Spools.normalize(data, null, today())
            values["filament_id"] = fid; values["weighed_at"] = null; values["created_at"] = now(); values["updated_at"] = values["created_at"]
            val sid = db.insert("INSERT INTO spools (${values.keys.joinToString(", ")}) VALUES (${values.keys.joinToString(", ") { "?" }})", *values.values.toTypedArray())
            json(spoolOut(sid), 201)
        }
        put("/api/spools/{sid}") { req ->
            val sid = pathInt(req, "sid")
            val data = body(req, Spools.IN)
            val current = fetchSpool(sid)
            updateSpool(sid, Spools.normalize(data, current, today()))
            json(spoolOut(sid))
        }
        delete("/api/spools/{sid}") { req ->
            val sid = pathInt(req, "sid")
            fetchSpool(sid)
            db.exec("DELETE FROM spools WHERE id = ?", sid)
            ApiResponse.noContent()
        }
        post("/api/spools/{sid}/weigh") { req ->
            val sid = pathInt(req, "sid")
            val data = body(req, Spools.WEIGH)
            val current = fetchSpool(sid)
            val tare = (data["tare_weight"] ?: current["tare_weight"]) as Number? ?: throw ApiError(422, "Vul het gewicht van de lege spool in")
            val changes = consume(current, long(data["gross"]) - tare.toLong())
            updateSpool(sid, linkedMapOf("tare_weight" to tare.toLong(), "weighed_at" to now()))
            logUsage(current, long(current["remaining"]) - long(changes["remaining"]), "weigh")
            json(spoolOut(sid))
        }
        post("/api/spools/{sid}/use") { req ->
            val sid = pathInt(req, "sid")
            val data = body(req, Spools.USE)
            val current = fetchSpool(sid)
            val changes = consume(current, long(current["remaining"]) - long(data["grams"]))
            logUsage(current, long(current["remaining"]) - long(changes["remaining"]), "manual")
            json(spoolOut(sid))
        }
        post("/api/spools/{sid}/load") { req ->
            val sid = pathInt(req, "sid")
            val data = body(req, Spools.LOAD)
            val current = fetchSpool(sid)
            if (current["status"] == "empty") throw ApiError(409, "Deze spool is op")
            val printer = data["printer"] as String; val slot = data["slot"] as Long?
            if (slot == null) db.exec("UPDATE spools SET printer = NULL, slot = NULL WHERE printer = ? COLLATE NOCASE AND slot IS NULL AND id <> ?", printer, sid)
            else db.exec("UPDATE spools SET printer = NULL, slot = NULL WHERE printer = ? COLLATE NOCASE AND slot = ? AND id <> ?", printer, slot, sid)
            val changes = linkedMapOf<String, Any?>("printer" to printer, "slot" to slot)
            if (current["status"] == "sealed") { changes["status"] = "open"; changes["opened_at"] = (current["opened_at"] as String?)?.ifEmpty { null } ?: today().toString() }
            updateSpool(sid, changes)
            json(spoolOut(sid))
        }
        post("/api/spools/{sid}/unload") { req ->
            val sid = pathInt(req, "sid")
            fetchSpool(sid)
            updateSpool(sid, linkedMapOf("printer" to null, "slot" to null))
            json(spoolOut(sid))
        }
        post("/api/spools/{sid}/dried") { req ->
            val sid = pathInt(req, "sid")
            val data = optBody(req, Spools.DRIED) ?: mutableMapOf()
            val current = fetchSpool(sid)
            if (current["status"] == "empty") throw ApiError(409, "Deze spool is op")
            val whenDate = ((data["date"] as LocalDate?) ?: today()).toString()
            val changes = linkedMapOf<String, Any?>("dried_at" to whenDate)
            if (current["status"] == "sealed") { changes["status"] = "open"; changes["opened_at"] = (current["opened_at"] as String?)?.ifEmpty { null } ?: whenDate }
            updateSpool(sid, changes)
            json(spoolOut(sid))
        }
        get("/api/drying") { json(dryingList()) }
        get("/api/printers") { json(printers()) }
        get("/api/today") {
            val openJobs = db.query("SELECT id FROM jobs WHERE status IN ('planned', 'printing') ORDER BY status = 'printing' DESC, created_at DESC, id DESC LIMIT 20")
                .map { jobOut(it.long("id")!!) }
            json(linkedMapOf("printers" to printers(), "low" to Stats.lowStock(db, pref().lowStock, pref().dryDays, today()),
                "drying" to dryingList(), "recent" to Stats.recentUsage(db, clock.instant().atOffset(java.time.ZoneOffset.UTC)),
                "jobs" to openJobs, "backup" to backup.problem(pref().backupKeep > 0)))
        }

        // ---------- printopdrachten ----------
        post("/api/jobs") { req ->
            val data = body(req, Jobs.IN)
            val slots: MutableList<MutableMap<String, Any?>>
            val source: String; val slicerName: String?; val est: Long?
            @Suppress("UNCHECKED_CAST") val filaments = data["filaments"] as List<Map<String, Any?>>?
            if (data["lines"] != null) {
                @Suppress("UNCHECKED_CAST") val meta = Jobs.parseMeta(data["lines"] as List<String>)
                slots = Jobs.slots(meta); source = "slicer"; slicerName = meta.slicer; est = meta.estSeconds
                if (slots.isEmpty()) throw ApiError(422, "Geen filamentgewicht gevonden in de G-code (verwacht '; filament used [g] = …')")
            } else if (!filaments.isNullOrEmpty()) {
                slots = filaments.mapIndexed { i, f -> linkedMapOf<String, Any?>("idx" to i.toLong(), "profile" to f["profile"], "filament_id" to f["filament_id"], "grams" to Py.round(f["grams"] as Double, 2)) }.toMutableList()
                source = "manual"; slicerName = null; est = data["est_seconds"] as Long?
            } else throw ApiError(422, "Geef lines (G-code) of filaments op")
            val name = Jobs.cleanName(data["name"] as String?) ?: "Print"
            val printer = (data["printer"] as String?)?.trim()?.ifEmpty { null }
            if (source == "slicer") matchProfiles(slots)
            val known = existingIds(slots.map { it["filament_id"] as String? })
            if (source == "manual") {
                val missing = slots.mapNotNull { it["filament_id"] as String? }.filter { it !in known }
                if (missing.isNotEmpty()) throw ApiError(404, "Onbekend filament: ${missing.joinToString(", ")}")
            }
            db.exec("DELETE FROM jobs WHERE status = 'planned' AND source = ? AND name = ? AND IFNULL(printer, '') = IFNULL(?, '') COLLATE NOCASE", source, name, printer)
            val jid = db.insert("INSERT INTO jobs (name, printer, source, slicer, est_seconds, created_at) VALUES (?, ?, ?, ?, ?, ?)", name, printer, source, slicerName, est, now())
            for (s in slots) db.exec("INSERT INTO job_filaments (job_id, idx, profile, filament_id, grams) VALUES (?, ?, ?, ?, ?)",
                jid, s["idx"], s["profile"], (s["filament_id"] as String?)?.takeIf { it in known }, s["grams"])
            val job = jobOut(jid)
            publish(linkedMapOf("type" to "job", "event" to "planned", "job" to job))
            json(job, 201)
        }
        get("/api/jobs") { req ->
            val limit = maxOf(1L, minOf(qInt(req, "limit", 50)!!, 200L))
            val wanted = (req.q("status") ?: "").split(",").filter { it in listOf("planned", "printing", "done", "cancelled") }
            var sql = "SELECT id FROM jobs"
            if (wanted.isNotEmpty()) sql += " WHERE status IN (${wanted.joinToString(",") { "?" }})"
            sql += " ORDER BY created_at DESC, id DESC LIMIT ?"
            json(db.query(sql, *(wanted + limit).toTypedArray()).map { jobOut(it.long("id")!!) })
        }
        post("/api/jobs/start") { req ->
            val data = body(req, Jobs.START)
            val printer = (data["printer"] as String?)?.trim()?.ifEmpty { null }
            val job = (data["job_id"] as Long?)?.takeIf { it != 0L }?.let { jobOut(it) } ?: pickJob(printer, listOf("planned"))
            val started = startJob(job, printer)
            publish(linkedMapOf("type" to "job", "event" to "started", "job" to started))
            json(started)
        }
        post("/api/jobs/finish") { req ->
            val data = body(req, Jobs.FINISH)
            val printer = (data["printer"] as String?)?.trim()?.ifEmpty { null }
            val job = (data["job_id"] as Long?)?.takeIf { it != 0L }?.let { jobOut(it) } ?: pickJob(printer, listOf("planned", "printing"))
            val result = finishJob(job, data["fraction"] as Double)
            publish(LinkedHashMap<String, Any?>().apply { put("type", "job"); put("event", "finished"); putAll(result) })
            json(result)
        }
        get("/api/jobs/{jid}") { req -> json(jobOut(pathInt(req, "jid"))) }
        put("/api/jobs/{jid}/filaments/{idx}") { req ->
            val jid = pathInt(req, "jid"); val idx = pathInt(req, "idx")
            val data = body(req, Jobs.SLOT)
            val job = jobOut(jid)
            if (job["status"] in listOf("done", "cancelled")) throw ApiError(409, "Deze print is al afgerond")
            val fid = data["filament_id"] as String?
            if (fid != null && existingIds(listOf(fid)).isEmpty()) throw ApiError(404, "Onbekend filament: $fid")
            val n = db.exec("UPDATE job_filaments SET filament_id = ? WHERE job_id = ? AND idx = ?", fid, jid, idx)
            if (n == 0) throw ApiError(404, "Geen filamentslot met dit nummer")
            json(jobOut(jid))
        }
        delete("/api/jobs/{jid}") { req ->
            val jid = pathInt(req, "jid")
            val job = jobOut(jid)
            if (job["status"] == "done") throw ApiError(409, "Afgeronde prints blijven bewaard (verbruik is al afgeboekt)")
            db.exec("DELETE FROM jobs WHERE id = ?", jid)
            publish(linkedMapOf("type" to "job", "event" to "deleted", "job" to mapOf("id" to jid)))
            ApiResponse.noContent()
        }
        post("/api/jobs/{jid}/start") { req ->
            val job = startJob(jobOut(pathInt(req, "jid")), null)
            publish(linkedMapOf("type" to "job", "event" to "started", "job" to job))
            json(job)
        }
        post("/api/jobs/{jid}/finish") { req ->
            val jid = pathInt(req, "jid")
            val data = optBody(req, Jobs.FINISH)
            val result = finishJob(jobOut(jid), (data?.get("fraction") as Double?) ?: 1.0)
            publish(LinkedHashMap<String, Any?>().apply { put("type", "job"); put("event", "finished"); putAll(result) })
            json(result)
        }
        get("/api/slicer/script.{kind}") { req ->
            val files = mapOf("py" to ("filament_wiel_job.py" to "text/x-python"), "ps1" to ("filament_wiel_job.ps1" to "text/plain"))
            val (fname, mime) = files[req.param("kind")] ?: throw ApiError(404, "Onbekend script")
            val url = req.q("url") ?: ""; val printer = req.q("printer") ?: ""
            if (!Regex("""https?://[A-Za-z0-9.\-:\[\]]+(/[\w./-]*)?""").matches(url)) throw ApiError(422, "Geef het adres van de app mee (url=https://…)")
            if (printer.length > 80 || printer.any { it in "\"'`$\r\n" }) throw ApiError(422, "Ongeldige printernaam")
            val src = resource("slicer_scripts/$fname")?.decodeToString() ?: throw ApiError(404, "Onbekend script")
            val out = src.replace("__URL__", url.trimEnd('/')).replace("__PRINTER__", printer).replace("__TOKEN__", "")
            download(out.toByteArray(), "$mime; charset=utf-8", "attachment; filename=\"$fname\"")
        }

        // ---------- verbruik, tarra, statistiek ----------
        post("/api/usage") { req ->
            val data = body(req, Spools.USAGE)
            val grams = maxOf(1L, Py.round(data["grams"] as Double))
            val current = spoolForUsage(data)
            if (current["status"] == "empty") throw ApiError(409, "Spool #${current["id"]} staat al op leeg")
            val changes = consume(current, long(current["remaining"]) - grams)
            val cost = logUsage(current, long(current["remaining"]) - long(changes["remaining"]), "print", data["job"] as String?)
            val spool = spoolOut(long(current["id"]))
            publish(linkedMapOf("type" to "usage", "filament_id" to spool["filament_id"], "spool_id" to spool["id"], "grams" to grams,
                "remaining" to spool["remaining"], "job" to data["job"], "cost" to cost))
            json(linkedMapOf("spool" to spool, "filament_id" to spool["filament_id"], "grams" to grams, "remaining" to spool["remaining"],
                "empty" to (spool["status"] == "empty"), "cost" to cost))
        }
        get("/api/tare") { req ->
            val brand = (req.q("brand") ?: "").trim()
            val row = db.one("SELECT s.tare_weight FROM spools s JOIN filaments f ON f.id = s.filament_id" +
                " WHERE f.brand = ? COLLATE NOCASE AND s.tare_weight IS NOT NULL ORDER BY s.updated_at DESC, s.id DESC LIMIT 1", brand)
            val shops = db.query("SELECT shop FROM spools WHERE shop IS NOT NULL AND shop <> '' GROUP BY shop COLLATE NOCASE ORDER BY MAX(updated_at) DESC LIMIT 30").map { it[0] }
            json(linkedMapOf("brand" to brand, "tare_weight" to row?.get(0), "low_stock" to pref().lowStock.toLong(), "shops" to shops))
        }
        get("/api/stats") { req ->
            val months = req.q("months") ?: "12"
            val n: Int? = if (months == "all") null else {
                val v = months.trim().toIntOrNull() ?: 0
                if (v !in 1..Stats.MAX_MONTHS) throw ApiError(422, "months: 1–120 of all")
                v
            }
            json(Stats.build(db, n, today()))
        }
        // ---------- bestellijst ----------
        get("/api/shopping") { json(linkedMapOf("items" to Shopping.list(db, pref().lowStock, pref().dryDays, today()))) }
        get("/api/shopping.txt") { req ->
            val items = Shopping.list(db, pref().lowStock, pref().dryDays, today())
            ApiResponse(200, Shopping.asText(items, today(), req.q("lang") == "en").toByteArray(), "text/plain; charset=utf-8", emptyMap())
        }
        put("/api/shopping/{fid}") { req ->
            val fid = resolveId(req.param("fid"))
            val data = body(req, Shopping.IN)
            if (db.one("SELECT 1 FROM filaments WHERE id = ?", fid) == null) throw ApiError(404, "Filament niet gevonden")
            Shopping.mark(db, fid, data["ordered"] as Boolean?, data["manual"] as Boolean?, now())
            json(linkedMapOf("items" to Shopping.list(db, pref().lowStock, pref().dryDays, today())))
        }
        get("/api/stock.csv") {
            val stock = Spools.stockMap(db, pref().lowStock, null, pref().dryDays, today())
            val rows = db.query("SELECT * FROM filaments WHERE archived = 0")
            val prices = Spools.lastPrices(db)
            val order = mapOf("empty" to 0, "low" to 1, "ok" to 2)
            val items = rows.filter { it.string("id") in stock }.map { Filaments.out(it, stock[it.string("id")], null) }.sortedWith(compareBy(
                { order[(it["stock"] as Map<*, *>)["state"]] ?: 9 }, { (it["stock"] as Map<*, *>)["remaining"] as Long }, { it["id"] as String }))
            download(Transfer.stockCsv(items, prices).toByteArray(), "text/csv; charset=utf-8", "attachment; filename=\"voorraad-${today()}.csv\"")
        }

        // ---------- tags ----------
        get("/api/filaments/{fid}/tags") { req -> json(Tags.forFilament(db, requireFilament(req.param("fid")))) }
        get("/api/tags/{uid}") { req -> json(tagOr404(cleanUid(req.param("uid")))) }
        post("/api/tags") { req ->
            val data = body(req, Tags.IN)
            val fid = (data["filament_id"] as String?)?.let { requireFilament(it) }
            val sid = data["spool_id"] as Long?
            if (sid != null) fetchSpool(sid)
            val uid = data["uid"] as String; val tray = data["tray_uid"] as String?
            putTag(uid, fid, sid, now(), tray)
            if (tray != null) db.exec("UPDATE tags SET filament_id = ?, spool_id = ? WHERE tray_uid = ? AND uid <> ?", fid, sid, tray, uid)
            json(tagOr404(uid))
        }
        delete("/api/tags/{uid}") { req ->
            val uid = cleanUid(req.param("uid"))
            tagOr404(uid)
            db.exec("DELETE FROM tags WHERE uid = ?", uid)
            ApiResponse.noContent()
        }
        post("/api/scan") { req ->
            val data = body(req, Tags.SCAN)
            val uid = data["uid"] as String
            @Suppress("UNCHECKED_CAST") val blocks = data["blocks"] as Map<String, String>?
            val info = if (!blocks.isNullOrEmpty()) Bambu.parse(Bambu.parseBlocks(blocks)) else null
            var auto = false
            var tag = Tags.resolve(db, uid)
            if (tag == null && info?.trayUid != null) {
                val sib = db.one("SELECT filament_id, spool_id FROM tags WHERE tray_uid = ? LIMIT 1", info.trayUid)
                if (sib != null) { putTag(uid, sib.string("filament_id"), sib.long("spool_id"), now(), info.trayUid); tag = Tags.resolve(db, uid); auto = true }
            }
            if (tag != null) db.exec("UPDATE tags SET last_seen_at = ?, tray_uid = COALESCE(tray_uid, ?) WHERE uid = ?", now(), info?.trayUid, uid)
            val suggestions = if (info != null && tag == null) bambuSuggestions(info) else emptyList()
            val event = linkedMapOf<String, Any?>("type" to "scan", "uid" to uid, "label" to Tags.prettyUid(uid), "known" to (tag != null),
                "filament_id" to tag?.get("filament_id"), "spool_id" to tag?.get("spool_id"), "source" to data["source"])
            if (auto) event["auto_linked"] = true
            if (info != null && tag == null) { event["bambu"] = info.dump().apply { put("prefill", info.prefill()) }; event["suggestions"] = suggestions }
            publish(event)
            json(LinkedHashMap(event).apply { put("listeners", hub.count.toLong()) })
        }
        get("/t/{uid}") { req ->
            val uid = try { Tags.normalizeUid(req.param("uid")) } catch (e: Tags.BadUid) { return@get ApiResponse.redirect("/") }
            val tag = Tags.resolve(db, uid)
            if (tag != null) db.exec("UPDATE tags SET last_seen_at = ? WHERE uid = ?", now(), uid)
            if (tag == null) return@get ApiResponse.redirect("/?tag=${pyQuote(uid)}")
            var target = "/f/${pyQuote(tag["filament_id"] as String)}"
            tag["spool_id"]?.let { target += "?spool=$it" }
            ApiResponse.redirect(target)
        }

        // ---------- kleur zoeken ----------
        get("/api/match") { req ->
            val hex = qRequired(req, "hex")
            var limit = qInt(req, "limit", 5)!!
            val archived = qBool(req, "archived", false); val inStock = qBool(req, "in_stock", false)
            val target = try { Colors.normalizeHex(if (hex.startsWith("#")) hex else "#$hex") } catch (e: Colors.InvalidHex) { throw ApiError(422, e.message!!) }
            limit = maxOf(1L, minOf(limit, 50L))
            val stock = Spools.stockMap(db, pref().lowStock, null, pref().dryDays, today())
            val out = mutableListOf<LinkedHashMap<String, Any?>>()
            for (r in db.query("SELECT * FROM filaments")) {
                val f = Filaments.out(r, stock[r.string("id")], null)
                if (f["archived"] == true && !archived) continue
                val state = (f["stock"] as Map<*, *>)["state"]
                if (inStock && state !in listOf("ok", "low")) continue
                @Suppress("UNCHECKED_CAST") val hexes = listOf(f["color_hex"] as String) + ((f["extra_colors"] as List<String>?) ?: emptyList())
                val best = hexes.map { Colors.distance(target, it) to it }.minWith(compareBy({ it.first }, { it.second }))
                out += linkedMapOf("id" to f["id"], "name" to "${f["brand"]} ${f["material"]} ${f["color_name"]}", "color_hex" to f["color_hex"],
                    "matched_hex" to best.second, "delta_e" to Py.round(best.first, 2), "label" to Colors.matchLabel(best.first), "stock" to state)
            }
            json(linkedMapOf("hex" to target, "matches" to out.sortedWith(compareBy({ it["delta_e"] as Double }, { it["id"] as String })).take(limit.toInt())))
        }

        // ---------- printadvies ----------
        fun adviceInputs(): Triple<List<Map<String, Any?>>, Map<String, Double>, Map<String, Any?>> {
            val stock = Spools.stockMap(db, pref().lowStock, null, pref().dryDays, today())
            val fils = db.query("SELECT * FROM filaments ORDER BY id").map { Filaments.out(it, stock[it.string("id")], null) }
            val prices = Shopping.purchases(db).mapNotNull { (fid, p) -> (p["last"] as Map<*, *>?)?.let { fid to (it["price_per_kg"] as Double) } }.toMap()
            return Triple(fils, prices, pref().printer)
        }
        get("/api/advice/options") {
            json(linkedMapOf("purposes" to Advice.purposes(), "relations" to Advice.RELATIONS.map { (k, v) -> linkedMapOf("id" to k, "label" to v) },
                "printer" to pref().printer))
        }
        post("/api/advice") { req ->
            val data = body(req, Advice.IN)
            val (fils, prices, printer) = adviceInputs()
            json(Advice.advise(fils, data, printer, prices))
        }

        // ---------- kalibratie per nozzle ----------
        put("/api/filaments/{fid}/variants/{nozzle}") { req ->
            val nozzle = cleanNozzle(req.param("nozzle")) ?: throw ApiError(422, "Nozzle ontbreekt")
            if (nozzle == pref().defaultNozzle) throw ApiError(422, "$nozzle is de standaardnozzle: pas de waarden van het filament zelf aan")
            val data = body(req, Variants.IN)
            val fid = requireFilament(req.param("fid"))
            val count = (db.scalar("SELECT COUNT(*) FROM variants WHERE filament_id = ? AND nozzle <> ?", fid, nozzle) as Number).toInt()
            if (count >= Variants.MAX_VARIANTS) throw ApiError(422, "Maximaal ${Variants.MAX_VARIANTS} nozzles per filament")
            val old = Variants.map(db, fid)[fid]?.get(nozzle) ?: emptyMap()
            val row = Variants.toRow(data).apply { put("filament_id", fid); put("nozzle", nozzle); put("updated_at", now()) }
            upsertVariant(row)
            val result = fetch(fid)!!
            @Suppress("UNCHECKED_CAST") val nv = (result["variants"] as Map<String, Map<String, Any?>>)[nozzle] ?: emptyMap()
            val (before, after) = History.diff(old, nv, Variants.FIELDS)
            History.record(db, now(), fid, label(result), "variant", before, after, who(), nozzle)
            json(result)
        }
        delete("/api/filaments/{fid}/variants/{nozzle}") { req ->
            val nozzle = cleanNozzle(req.param("nozzle"))
            val fid = requireFilament(req.param("fid"))
            val old = Variants.map(db, fid)[fid]?.get(nozzle) ?: emptyMap()
            if (db.exec("DELETE FROM variants WHERE filament_id = ? AND nozzle = ?", fid, nozzle) == 0) throw ApiError(404, "Geen waarden voor nozzle ${Py.str(nozzle)}")
            val result = fetch(fid)!!
            val before = LinkedHashMap<String, Any?>(); for (k in Variants.FIELDS) old[k]?.let { before[k] = it }
            History.record(db, now(), fid, label(result), "variant-delete", before, emptyMap(), who(), nozzle)
            json(result)
        }

        // ---------- logboek ----------
        get("/api/history") { req ->
            val limit = maxOf(1L, minOf(qInt(req, "limit", 200)!!, 500L))
            val beforeId = qInt(req, "before_id", null)?.takeIf { it != 0L }
            val rows = if (beforeId != null) db.query("SELECT * FROM history WHERE id < ? ORDER BY id DESC LIMIT ?", beforeId, limit)
            else db.query("SELECT * FROM history ORDER BY id DESC LIMIT ?", limit)
            json(rows.map(History::out))
        }
        get("/api/filaments/{fid}/history") { req ->
            val fid = requireFilament(req.param("fid"))
            json(db.query("SELECT * FROM history WHERE filament_id = ? ORDER BY id DESC LIMIT 500", fid).map(History::out))
        }
        post("/api/history/{hid}/restore") { req ->
            val hid = pathInt(req, "hid")
            val row = db.one("SELECT * FROM history WHERE id = ?", hid) ?: throw ApiError(404, "Onbekende wijziging")
            val entry = History.out(row)
            val fid = entry["filament_id"] as String?
            if (entry["calibration"] != true || fid.isNullOrEmpty()) throw ApiError(409, "Deze wijziging bevat geen kalibratie om terug te zetten")
            val current = fetch(fid) ?: throw ApiError(404, "Filament bestaat niet meer")
            @Suppress("UNCHECKED_CAST") val entryBefore = entry["before"] as Map<String, Any?>
            val restore = entryBefore.filterKeys { it in History.CALIBRATION }
            val nozzle = entry["nozzle"] as String?
            val before: LinkedHashMap<String, Any?>; val after: LinkedHashMap<String, Any?>
            if (entry["kind"] == "variant" && !nozzle.isNullOrEmpty()) {
                @Suppress("UNCHECKED_CAST") val old = (current["variants"] as Map<String, Map<String, Any?>>)[nozzle] ?: emptyMap()
                val merged = LinkedHashMap(old).apply { putAll(restore) }
                val vals = LinkedHashMap<String, Any?>(); for (k in Variants.FIELDS) vals[k] = merged[k]
                upsertVariant(LinkedHashMap(vals).apply { put("filament_id", fid); put("nozzle", nozzle); put("updated_at", now()) })
                val d = History.diff(old, vals.filterValues { it != null }, Variants.FIELDS); before = d.first; after = d.second
            } else {
                if (restore.isNotEmpty()) db.exec("UPDATE filaments SET ${restore.keys.joinToString(", ") { "$it = ?" }}, updated_at = ? WHERE id = ?",
                    *(restore.values + now() + fid).toTypedArray())
                else db.exec("UPDATE filaments SET , updated_at = ? WHERE id = ?", now(), fid)
                val d = History.diff(current, fetch(fid)!!, History.CALIBRATION); before = d.first; after = d.second
            }
            val result = fetch(fid)!!
            History.record(db, now(), fid, label(result), "restore", before, LinkedHashMap(after).apply { put("_van", hid) }, who(), nozzle)
            json(result)
        }

        // ---------- slicerprofielen ----------
        get("/api/filaments/{fid}/profile.json") { req ->
            val slicer = qLiteral(req, "slicer", listOf("orca", "bambu", "anycubic"), "orca")
            val nozzle = cleanNozzle(req.q("nozzle"))
            val fid = requireFilament(req.param("fid"))
            val f = Slicer.forNozzle(fetch(fid)!!, nozzle, pref().defaultNozzle)
            download(Slicer.dumps(Slicer.profile(f, slicer)).toByteArray(), "application/json; charset=utf-8",
                "attachment; filename*=UTF-8''${pyQuote(Slicer.fileName(f))}")
        }
        get("/api/profiles.zip") { req ->
            val slicer = qLiteral(req, "slicer", listOf("orca", "bambu", "anycubic"), "orca")
            val archived = qBool(req, "archived", false)
            val nozzle = cleanNozzle(req.q("nozzle"))
            val rows = allFilamentsPlain().filter { archived || it["archived"] != true }.map { Slicer.forNozzle(it, nozzle, pref().defaultNozzle) }
            download(Slicer.bundle(rows, slicer), "application/zip", "attachment; filename=\"filamentprofielen-$slicer-${today()}.zip\"")
        }

        // ---------- export / import ----------
        get("/api/export") { req ->
            val format = qLiteral(req, "format", listOf("json", "csv"), "json")
            val rows = allFilamentsPlain()
            val spoolMap = allSpools(); val tagMap = allFilamentTags()
            for (r in rows) { r["spools"] = spoolMap[r["id"]] ?: emptyList<Any>(); r["tags"] = tagMap[r["id"]] ?: emptyList<Any>() }
            val (body, media) = if (format == "csv") Transfer.exportCsv(rows) to "text/csv; charset=utf-8"
            else Transfer.exportJson(rows, now()) to "application/json; charset=utf-8"
            download(body.toByteArray(), media, "attachment; filename=\"filament-wiel-${today()}.$format\"")
        }
        get("/api/example.csv") {
            val data = resource("seed/example.csv") ?: throw ApiError(404, "Voorbeelddata niet gevonden")
            ApiResponse(200, data, "text/csv; charset=utf-8", mapOf("Content-Disposition" to "attachment; filename=\"voorbeeld.csv\""))
        }
        post("/api/import") { req -> import(req) }

        // ---------- foto's ----------
        post("/api/filaments/{fid}/photo") { req ->
            val fid = resolveId(req.param("fid"))
            val file = upload(req)
            if (file.data.size > 20 * 1024 * 1024) throw ApiError(400, "Foto is groter dan 20 MB")
            val jpeg = try { photos.process(file.data) } catch (e: PhotoError) { throw ApiError(400, e.message!!) }
            val existing = fetch(fid) ?: throw ApiError(404, "Geen filament met dit ID")
            val name = "$fid-${randomHex(4)}.jpg"
            settings.photosDir.mkdirs()
            File(settings.photosDir, name).writeBytes(jpeg)
            db.exec("UPDATE filaments SET photo = ?, updated_at = ? WHERE id = ?", name, now(), fid)
            val updated = fetch(fid)!!
            photoRemove(existing["photo"] as String?)
            json(updated)
        }
        delete("/api/filaments/{fid}/photo") { req ->
            val fid = resolveId(req.param("fid"))
            val existing = fetch(fid) ?: throw ApiError(404, "Geen filament met dit ID")
            db.exec("UPDATE filaments SET photo = NULL, updated_at = ? WHERE id = ?", now(), fid)
            val updated = fetch(fid)!!
            photoRemove(existing["photo"] as String?)
            json(updated)
        }
        get("/photos/{name}") { req ->
            val name = req.param("name")
            val f = File(settings.photosDir, name)
            if (!Backup.PHOTO_RE.matches(name) || !f.isFile) throw ApiError(404, "Foto niet gevonden")
            FileResponse(f, "image/jpeg", mapOf("Cache-Control" to "private, max-age=31536000, immutable"))
        }

        // ---------- back-ups ----------
        get("/api/backups") { json(backupStatus()) }
        post("/api/backups") {
            val made = try { backup.create("handmatig", keepAuto = pref().backupKeep) } catch (e: Exception) { throw ApiError(500, "Back-up mislukt: ${e.message}") }
            json(made!!.filterKeys { it != "fingerprint" }, 201)
        }
        post("/api/backups/restore") { req ->
            val file = upload(req)
            if (file.data.size > Backup.MAX_UPLOAD) throw ApiError(413, "Bestand is te groot")
            settings.backups.mkdirs()
            val tmp = File(settings.backups, ".upload-${System.nanoTime()}.zip")
            try { tmp.writeBytes(file.data); doRestore(tmp) } finally { tmp.delete() }
        }
        get("/api/backups/{name}") { req ->
            val f = backup.pathFor(req.param("name")) ?: throw ApiError(404, "Back-up niet gevonden")
            FileResponse(f, "application/zip", mapOf("Content-Disposition" to "attachment; filename=\"${f.name}\"", "Cache-Control" to "no-store"))
        }
        delete("/api/backups/{name}") { req ->
            (backup.pathFor(req.param("name")) ?: throw ApiError(404, "Back-up niet gevonden")).delete()
            ApiResponse.noContent()
        }
        post("/api/backups/{name}/restore") { req -> doRestore(backup.pathFor(req.param("name")) ?: throw ApiError(404, "Back-up niet gevonden")) }

        // ---------- labels ----------
        get("/labels") { req -> labelsPage(req) }
    }

    private fun dryingList(): List<Map<String, Any?>> {
        val due = Spools.dueSpools(db, pref().dryDays, null, today())
        val names = db.query("SELECT id, brand, material, color_name, color_hex, dry_temp, dry_hours FROM filaments").associateBy { it.string("id") }
        val out = due.map { d ->
            val f = names[d.spool["filament_id"]]!!
            val spool = Spools.out(d.spool, f.string("material"), pref().dryDays, today())
            linkedMapOf("spool" to spool, "filament_id" to f["id"], "name" to "${f.string("brand")} ${f.string("material")} ${f.string("color_name")}",
                "color_hex" to f["color_hex"], "dry_temp" to f["dry_temp"], "dry_hours" to f.double("dry_hours"),
                "over" to long(d.state["days"]) - long(d.state["limit"]))
        }
        return out.sortedWith(compareBy({
            @Suppress("UNCHECKED_CAST") val dry = (it["spool"] as Map<String, Any?>)["dry"] as Map<String, Any?>
            -(it["over"] as Long).toDouble() / maxOf(1L, (dry["limit"] as Long?) ?: 0L)
        }, { it["filament_id"] as String }))
    }

    private fun printers(): List<Map<String, Any?>> {
        val out = LinkedHashMap<String, MutableList<Map<String, Any?>>>()
        for (r in db.query("SELECT s.*, f.brand, f.material, f.color_name, f.color_hex FROM spools s" +
            " JOIN filaments f ON f.id = s.filament_id WHERE s.printer IS NOT NULL ORDER BY s.printer, s.slot")) {
            out.getOrPut(r.string("printer")!!) { mutableListOf() } += linkedMapOf("slot" to r["slot"], "spool_id" to r["id"], "filament_id" to r["filament_id"],
                "remaining" to r["remaining"], "name" to "${r.string("brand")} ${r.string("material")} ${r.string("color_name")}", "color_hex" to r["color_hex"])
        }
        return out.map { (p, v) -> linkedMapOf("printer" to p, "spools" to v) }
    }

    private fun spoolForUsage(data: Map<String, Any?>): Map<String, Any?> {
        val uid = data["uid"] as String?
        if (!uid.isNullOrEmpty()) {
            val tag = Tags.resolve(db, cleanUid(uid)) ?: throw ApiError(404, "Onbekende tag")
            (tag["spool_id"] as Long?)?.let { return fetchSpool(it) }
            val rows = db.query("SELECT * FROM spools WHERE filament_id = ? AND status <> 'empty'" +
                " ORDER BY printer IS NULL, CASE status WHEN 'open' THEN 0 ELSE 1 END, id", tag["filament_id"])
            if (rows.isEmpty()) throw ApiError(409, "${tag["filament_id"]} heeft geen spool met voorraad")
            return rows[0].toMap()
        }
        val printer = data["printer"] as String?
        if (printer.isNullOrEmpty()) throw ApiError(422, "Geef printer (en slot) of uid op")
        val slot = data["slot"] as Long?
        val rows = if (slot != null) db.query("SELECT * FROM spools WHERE printer = ? COLLATE NOCASE AND slot = ?", printer, slot)
        else db.query("SELECT * FROM spools WHERE printer = ? COLLATE NOCASE", printer)
        if (rows.isEmpty()) throw ApiError(409, "Geen spool in $printer${if (slot != null) " slot $slot" else ""}: zet er een in via de app")
        if (rows.size > 1) throw ApiError(409, "Er zitten ${rows.size} spools in $printer: geef het slot op")
        return rows[0].toMap()
    }

    private fun backupStatus(): Map<String, Any?> {
        val folder = settings.backups.absoluteFile; val data = settings.dataDir.absoluteFile
        val sameDisk = folder.path == data.path || folder.path.startsWith(data.path + File.separator) || try {
            java.nio.file.Files.getFileStore((if (folder.exists()) folder else folder.parentFile).toPath()) == java.nio.file.Files.getFileStore(data.toPath())
        } catch (e: Exception) { false }
        return linkedMapOf("dir" to settings.backups.path, "same_disk" to sameDisk, "auto" to (pref().backupKeep > 0),
            "keep" to pref().backupKeep.toLong(), "hour" to pref().backupHour.toLong(), "last" to backup.readStatus().ifEmpty { null },
            "problem" to backup.problem(pref().backupKeep > 0), "backups" to backup.list().map { it.filterKeys { k -> k != "fingerprint" } })
    }

    private fun doRestore(path: File): ApiResponse {
        val result = try { backup.restore(path, pref().backupKeep) } catch (e: Backup.BackupError) { throw ApiError(422, e.message!!) }
        catch (e: java.io.IOException) { throw ApiError(500, "Terugzetten mislukt: ${e.message}") }
        hub.publish(LinkedHashMap<String, Any?>().apply { put("type", "restored"); putAll(result) })
        return json(result)
    }

    private fun import(req: ApiRequest): ApiResponse {
        val dryRun = qBool(req, "dry_run", true)
        val file = upload(req)
        val parsed = try { Transfer.parse(file.data, file.filename ?: "") } catch (e: Transfer.ImportError) { throw ApiError(400, e.message!!) }
        if (!dryRun) {
            try { backup.create("voor-import", keepAuto = pref().backupKeep) } catch (e: Exception) {
                throw ApiError(500, "Veiligheidskopie mislukt, import niet uitgevoerd: ${e.message}")
            }
        }
        val result = db.transaction {
            val existing = db.query("SELECT * FROM filaments").associate { it.string("id")!! to it.toMap() }
            val highest = existing.keys.maxOfOrNull { it.substring(1).toInt() } ?: 0
            val result = Transfer.plan(parsed.rows, parsed.columns, existing, highest + 1, if (parsed.format == "csv") 2 else 1,
                allSpools(), allFilamentTags(), Variants.map(db), today())
            if (!dryRun) applyImport(result)
            result
        }
        @Suppress("UNCHECKED_CAST")
        for (r in result["rows"] as List<MutableMap<String, Any?>>) { r.remove("values"); r.remove("spools"); r.remove("tags"); r.remove("variants") }
        result["format"] = parsed.format
        result["dry_run"] = dryRun
        return json(result)
    }

    @Suppress("UNCHECKED_CAST")
    private fun applyImport(result: Map<String, Any?>) {
        val now = now()
        for (r in result["rows"] as List<Map<String, Any?>>) {
            if (r["action"] !in listOf("new", "changed")) continue
            val fid = r["id"] as String
            val values = Filaments.rowValues(r["values"] as Map<String, Any?>, fid)
            values["updated_at"] = now
            val oldF = fetch(fid)
            if (r["action"] == "new") { values["photo"] = null; values["created_at"] = now; insertFilament(values) }
            else updateFilament(values, fid)
            (r["spools"] as List<Map<String, Any?>>?)?.let { spools ->
                val oldTags = db.query("SELECT id FROM spools WHERE filament_id = ? ORDER BY ${Spools.ORDER}", fid).map { sp ->
                    db.query("SELECT uid FROM tags WHERE spool_id = ?", sp["id"]).map { it.string("uid")!! }
                }
                db.exec("DELETE FROM spools WHERE filament_id = ?", fid)
                for ((i, sp0) in spools.withIndex()) {
                    val sp = LinkedHashMap(sp0)
                    val uids = (sp.remove(Transfer.TAGS_KEY) as List<String>?) ?: oldTags.getOrNull(i) ?: emptyList()
                    sp["filament_id"] = fid; sp["created_at"] = now; sp["updated_at"] = now
                    val sid = db.insert("INSERT INTO spools (${sp.keys.joinToString(", ")}) VALUES (${sp.keys.joinToString(", ") { "?" }})", *sp.values.toTypedArray())
                    for (uid in uids) putTag(uid, null, sid, now)
                }
            }
            val newF = fetch(fid)!!
            if (oldF == null) History.record(db, now(), fid, label(newF), "import", emptyMap(), mapOf("nieuw" to true), who())
            else { val (b, a) = History.diff(oldF, newF); History.record(db, now(), fid, label(newF), "import", b, a, who()) }
            (r["variants"] as Map<String, Map<String, Any?>>?)?.let { vs ->
                db.exec("DELETE FROM variants WHERE filament_id = ?", fid)
                for ((nozzle, vals) in vs) {
                    val row = LinkedHashMap<String, Any?>(); for (k in Variants.FIELDS) row[k] = vals[k]
                    row["filament_id"] = fid; row["nozzle"] = nozzle; row["updated_at"] = now
                    db.exec("INSERT INTO variants (${row.keys.joinToString(", ")}) VALUES (${row.keys.joinToString(", ") { "?" }})", *row.values.toTypedArray())
                }
            }
            (r["tags"] as List<String>?)?.let { tags ->
                db.exec("DELETE FROM tags WHERE filament_id = ?", fid)
                for (uid in tags) putTag(uid, fid, null, now)
            }
        }
    }

    private fun labelsPage(req: ApiRequest): ApiResponse {
        val format = req.q("format") ?: "a4-24"
        val which = qLiteral(req, "which", listOf("all", "stock", "selected"), "all")
        val material = req.q("material") ?: ""
        val archived = qBool(req, "archived", false)
        val start = qInt(req, "start", 1)!!
        val temps = qBool(req, "temps", false)
        var color = qBool(req, "color", false)
        val w = qFloat(req, "w"); val h = qFloat(req, "h")
        if (!req.query.containsKey("format")) color = true
        val sheet = Labels.sheetFor(format, w, h)
        // In de app (WebView-adres appassets…) is er geen adres dat buiten de app werkt: dan een app-link.
        val own = ownUrl(req)
        val target = Labels.cleanBase(req.q("base"), pref().publicUrl ?: if ("appassets.androidplatform.net" in own) Labels.APP_LINK_BASE else own)
            .let { if (it == Labels.APP_LINK_BASE.trimEnd('/')) Labels.APP_LINK_BASE else it } // cleanBase haalt de "/" weg
        val chosen = (req.query["id"] ?: emptyList()).mapNotNull { Ids.normalize(it) }.toSortedSet().toList()
        val rows = db.query("SELECT id, brand, material, color_name, color_hex, nozzle_temp_first, nozzle_temp, bed_temp, archived FROM filaments ORDER BY id").map { it.toMap() }
        val stock = if (which == "stock") Spools.stockMap(db, pref().lowStock, null, pref().dryDays, today()) else emptyMap()
        val visible = rows.filter { archived || !Transfer.truthy(it["archived"]) }
        val materials = visible.map { it["material"] as String }.toSet().sortedBy { Py.casefold(it) }
        var picked = visible
        if (which == "selected") picked = rows.filter { it["id"] in chosen }
        else if (which == "stock") picked = picked.filter { stock[it["id"]]?.get("state") in listOf("ok", "low") }
        if (material.isNotEmpty()) picked = picked.filter { Py.casefold(it["material"] as String) == Py.casefold(material) }
        val page = Labels.renderPage(picked, rows.filter { it in visible || it["id"] in chosen }, materials, sheet,
            if (format in Labels.FORMATS) format else "a4-24", which, material, archived, start, temps, color, target, chosen, settings.appVersion)
        return ApiResponse.text(page, "text/html; charset=utf-8", headers = mapOf("Cache-Control" to "no-store"))
    }

    private fun randomHex(bytes: Int): String {
        val b = ByteArray(bytes); java.security.SecureRandom().nextBytes(b)
        return b.joinToString("") { "%02x".format(it) }
    }

    private fun resource(name: String): ByteArray? = LocalApi::class.java.classLoader?.getResourceAsStream("filamentwiel/$name")?.use { it.readBytes() }
}
