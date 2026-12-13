package nl.filamentwiel.core.model

import nl.filamentwiel.core.api.JSON
import nl.filamentwiel.core.api.Model
import nl.filamentwiel.core.db.Migrator
import nl.filamentwiel.core.db.Sql
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.zip.CRC32
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipOutputStream

/**
 * Port van app/backup.py, met hetzelfde zipformaat (manifest.json + filaments.db + photos/), zodat een
 * back-up van de server in de app terug te zetten is en andersom.
 *
 * Kopiëren gaat rij voor rij via [Sql] (geen SQLite-backup-API of ATTACH: die zijn er op Android niet of
 * zetten WAL uit). De gegevens zijn klein genoeg.
 */
class Backup(
    private val db: Sql,
    /** Opent een los databasebestand zonder WAL en zonder foreign keys (voor kopieën). */
    private val openFile: (String) -> Sql,
    private val photosDir: File,
    val dir: File,
    private val appVersion: String,
    private val now: () -> ZonedDateTime,
) {
    class BackupError(message: String) : Exception(message)

    companion object {
        val NAME_RE = Regex("""^filament-wiel-(\d{8}-\d{6})(?:-(\d+))?-(auto|handmatig|voor-terugzetten|voor-import)\.zip$""")
        val KINDS = listOf("auto", "handmatig", "voor-terugzetten", "voor-import")
        const val KEEP_SAFETY = 5
        const val STATUS_FILE = "status.json"
        const val MAX_UNPACKED = 4L * 1024 * 1024 * 1024
        const val MAX_UPLOAD = 2L * 1024 * 1024 * 1024
        val PHOTO_RE = Regex("""^F\d{3}-[0-9a-f]{8}\.jpg$""")
        private val lock = Any()
        private val memory = HashMap<String, Map<String, Any?>>()

        /** Volgorde waarin tabellen gevuld worden (ouders eerst). */
        private val TABLE_ORDER = listOf("schema_version", "filaments", "spools", "tags", "usage", "variants", "history", "jobs", "job_filaments", "settings", "shopping")

        fun iso(t: ZonedDateTime): String = nl.filamentwiel.core.Clock.isoSeconds(t.toOffsetDateTime())
    }

    // ---------- kopiëren ----------
    private fun tables(s: Sql): List<String> =
        s.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map { it.string("name")!! }

    private fun columns(s: Sql, table: String) = s.query("PRAGMA table_info(\"$table\")").map { it.string("name")!! }

    private fun ordered(names: Collection<String>) = names.sortedWith(compareBy({ TABLE_ORDER.indexOf(it).let { i -> if (i < 0) 99 else i } }, { it }))

    /** Alle rijen van [src] naar [dst] (zelfde schema); [dst] wordt eerst leeggemaakt. */
    private fun copyRows(src: Sql, dst: Sql) {
        val shared = tables(src).toSet() intersect tables(dst).toSet()
        dst.transaction {
            for (t in ordered(shared).reversed()) dst.exec("DELETE FROM \"$t\"")
            for (t in ordered(shared)) {
                val cols = columns(src, t).toSet().let { sc -> columns(dst, t).filter { it in sc } }
                if (cols.isEmpty()) continue
                val list = cols.joinToString(", ") { "\"$it\"" }
                val marks = cols.joinToString(", ") { "?" }
                for (r in src.query("SELECT $list FROM \"$t\"")) dst.exec("INSERT INTO \"$t\" ($list) VALUES ($marks)", *cols.map { r[it] }.toTypedArray())
            }
            val hasSeq = { s: Sql -> s.one("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'") != null }
            if (hasSeq(src) && hasSeq(dst)) {
                dst.exec("DELETE FROM sqlite_sequence")
                for (r in src.query("SELECT name, seq FROM sqlite_sequence")) dst.exec("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)", r["name"], r["seq"])
            }
        }
    }

    /** Consistente kopie van de live database naar [dest] (nieuw bestand). */
    fun snapshot(dest: File) {
        dest.delete()
        val out = openFile(dest.path)
        try {
            Migrator.migrate(out)
            db.transaction { copyRows(db, out) }
        } finally { out.close() }
    }

    private fun photoFiles(): List<File> =
        (photosDir.listFiles() ?: emptyArray()).filter { it.isFile && PHOTO_RE.matches(it.name) }.sortedBy { it.name }

    private fun counts(s: Sql): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        for (t in listOf("filaments", "spools", "usage", "jobs")) {
            try { out[t] = (s.scalar("SELECT COUNT(*) FROM $t") as Number).toLong() } catch (e: Exception) { }
        }
        out["schema"] = try { Migrator.currentVersion(s).toLong() } catch (e: Exception) { 0L }
        return out
    }

    private fun fingerprint(s: Sql, files: List<File>): String {
        val h = MessageDigest.getInstance("SHA-256")
        for (t in tables(s)) {
            h.update("table $t\n".toByteArray())
            for (r in s.query("SELECT * FROM \"$t\" ORDER BY rowid")) {
                h.update(r.columns.indices.joinToString("\u0001") { i ->
                    when (val v = r[i]) { null -> "\u0000"; is ByteArray -> v.joinToString("") { "%02x".format(it) }; else -> v.toString() }
                }.toByteArray())
                h.update("\n".toByteArray())
            }
        }
        for (p in files) h.update("${p.name}:${p.length()}".toByteArray())
        return h.digest().joinToString("") { "%02x".format(it) }
    }

    private fun newName(kind: String, t: ZonedDateTime): String {
        val stamp = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss").format(t)
        // Volgnummer uniek per seconde, over alle soorten heen (anders willekeurige volgorde in de lijst).
        val taken = (dir.listFiles() ?: emptyArray()).mapNotNull { NAME_RE.matchEntire(it.name) }
            .filter { it.groupValues[1] == stamp }.map { it.groupValues[2].toIntOrNull() ?: 1 }
        return if (taken.isEmpty()) "filament-wiel-$stamp-$kind.zip" else "filament-wiel-$stamp-${taken.max() + 1}-$kind.zip"
    }

    /** Back-up maken. Met [skipUnchanged]: null als er niets veranderd is sinds de vorige. */
    fun create(kind: String = "handmatig", skipUnchanged: Boolean = false, keepAuto: Int = 14): Map<String, Any?>? {
        require(kind in KINDS) { kind }
        synchronized(lock) {
            dir.mkdirs()
            val tmp = File(dir, ".tmp-${System.nanoTime()}").apply { mkdirs() }
            val name: String
            try {
                val tmpDb = File(tmp, "filaments.db")
                snapshot(tmpDb)
                val files = photoFiles()
                val copy = openFile(tmpDb.path)
                val fp: String; val c: Map<String, Any?>
                try { fp = fingerprint(copy, files); c = counts(copy) } finally { copy.close() }
                if (skipUnchanged) {
                    val latest = list().firstOrNull()
                    if (latest != null && latest["fingerprint"] == fp) return null
                }
                val t = now()
                val manifest = linkedMapOf<String, Any?>("app" to "filament-wiel", "version" to appVersion, "kind" to kind,
                    "created_at" to iso(t), "counts" to LinkedHashMap(c).apply { put("photos", files.size.toLong()) }, "fingerprint" to fp)
                name = newName(kind, t)
                val part = File(tmp, name)
                ZipOutputStream(FileOutputStream(part)).use { z ->
                    z.putNextEntry(ZipEntry("manifest.json")); z.write(PyJson.dumps(manifest, ensureAscii = false, indent = 2).toByteArray()); z.closeEntry()
                    z.putNextEntry(ZipEntry("filaments.db")); FileInputStream(tmpDb).use { it.copyTo(z) }; z.closeEntry()
                    for (p in files) { // JPEG comprimeert niet verder
                        val bytes = p.readBytes()
                        val e = ZipEntry("photos/${p.name}").apply {
                            method = ZipEntry.STORED; size = bytes.size.toLong(); compressedSize = bytes.size.toLong()
                            crc = CRC32().apply { update(bytes) }.value
                        }
                        z.putNextEntry(e); z.write(bytes); z.closeEntry()
                    }
                }
                if (!part.renameTo(File(dir, name))) throw java.io.IOException("Kan ${name} niet opslaan in $dir")
            } finally { tmp.deleteRecursively() }
            prune(keepAuto)
            return describe(File(dir, name))
        }
    }

    // ---------- lijst / opruimen ----------
    fun describe(path: File): LinkedHashMap<String, Any?> {
        val m = NAME_RE.matchEntire(path.name)
        val info = linkedMapOf<String, Any?>("name" to path.name, "kind" to m?.groupValues?.get(3), "size" to path.length())
        try {
            val manifest = ZipFile(path).use { z ->
                val e = z.getEntry("manifest.json") ?: throw java.io.IOException("geen manifest")
                Model.plain(JSON.parseToJsonElement(z.getInputStream(e).readBytes().decodeToString())) as Map<*, *>
            }
            info["created_at"] = manifest["created_at"]; info["version"] = manifest["version"]
            info["counts"] = manifest["counts"] ?: emptyMap<String, Any?>(); info["fingerprint"] = manifest["fingerprint"]
        } catch (e: Exception) {
            val stamp = m?.let { LocalDateTime.parse(it.groupValues[1], DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss")) }
            info["created_at"] = stamp?.let { DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss").format(it) }
            info["version"] = null; info["counts"] = emptyMap<String, Any?>(); info["fingerprint"] = null; info["damaged"] = true
        }
        return info
    }

    fun list(): List<LinkedHashMap<String, Any?>> {
        val files = (dir.listFiles() ?: return emptyList()).filter { it.isFile && NAME_RE.matches(it.name) }
        return files.sortedWith(compareByDescending<File> { NAME_RE.matchEntire(it.name)!!.groupValues[1] }
            .thenByDescending { NAME_RE.matchEntire(it.name)!!.groupValues[2].ifEmpty { "1" }.toInt() }).map(::describe)
    }

    fun prune(keepAuto: Int = 14): List<String> {
        val keep = mapOf("auto" to keepAuto, "voor-terugzetten" to KEEP_SAFETY, "voor-import" to KEEP_SAFETY)
        val removed = mutableListOf<String>()
        val seen = HashMap<String, Int>()
        for (b in list()) {
            val kind = b["kind"] as String? ?: continue
            val k = keep[kind] ?: continue
            seen[kind] = (seen[kind] ?: 0) + 1
            if (seen[kind]!! > maxOf(k, 1)) { File(dir, b["name"] as String).delete(); removed += b["name"] as String }
        }
        return removed
    }

    fun pathFor(name: String): File? {
        if (!NAME_RE.matches(name)) return null
        return File(dir, name).takeIf { it.isFile }
    }

    // ---------- status ----------
    fun readStatus(): Map<String, Any?> {
        memory[dir.path]?.let { return LinkedHashMap(it) }
        return try { Model.plain(JSON.parseToJsonElement(File(dir, STATUS_FILE).readText())) as Map<String, Any?> } catch (e: Exception) { emptyMap() }
    }

    fun writeStatus(status: Map<String, Any?>) {
        memory[dir.path] = status
        try {
            dir.mkdirs()
            val tmp = File(dir, "$STATUS_FILE.tmp")
            tmp.writeText(PyJson.dumps(status, ensureAscii = false))
            tmp.renameTo(File(dir, STATUS_FILE))
        } catch (e: Exception) { }
    }

    fun runAuto(keep: Int = 14): Map<String, Any?> {
        val at = iso(now())
        val status = try {
            val made = create("auto", skipUnchanged = true, keepAuto = keep)
            linkedMapOf("at" to at, "result" to if (made != null) "created" else "unchanged", "name" to made?.get("name"))
        } catch (e: Exception) {
            linkedMapOf<String, Any?>("at" to at, "result" to "error", "error" to "${e::class.simpleName}: ${e.message}")
        }
        writeStatus(status)
        return status
    }

    fun problem(enabled: Boolean): String? {
        if (!enabled) return null
        val status = readStatus()
        if (status["result"] == "error") return "Automatische back-up mislukt: ${status["error"]}"
        val at = status["at"] as String? ?: return null
        val t = try { OffsetDateTime.parse(at) } catch (e: Exception) { return null }
        val age = java.time.Duration.between(t, now().toOffsetDateTime())
        if (age > java.time.Duration.ofHours(50)) return "Automatische back-up liep al ${age.toDays()} dagen niet"
        return null
    }

    fun due(): Boolean {
        val at = readStatus()["at"] as String? ?: return true
        return try { java.time.Duration.between(OffsetDateTime.parse(at), now().toOffsetDateTime()) > java.time.Duration.ofHours(24) } catch (e: Exception) { true }
    }

    // ---------- terugzetten ----------
    fun restore(zip: File, keepAuto: Int = 14): LinkedHashMap<String, Any?> {
        dir.mkdirs()
        val z = try { ZipFile(zip) } catch (e: Exception) { throw BackupError("Geen geldig zipbestand") }
        val tmp = File(dir, ".restore-${System.nanoTime()}").apply { mkdirs() }
        try {
            z.use {
                val entries = z.entries().toList()
                val names = entries.associateBy { it.name }
                if ("filaments.db" !in names) throw BackupError("Geen back-up van Filament-wiel (filaments.db ontbreekt)")
                if (entries.sumOf { maxOf(0L, it.size) } > MAX_UNPACKED) throw BackupError("Back-up is uitgepakt te groot")
                val manifest = try {
                    names["manifest.json"]?.let { Model.plain(JSON.parseToJsonElement(z.getInputStream(it).readBytes().decodeToString())) as? Map<*, *> } ?: emptyMap<String, Any?>()
                } catch (e: Exception) { emptyMap<String, Any?>() }
                val pics = entries.filter { it.name.startsWith("photos/") && it.name.count { c -> c == '/' } == 1 && PHOTO_RE.matches(it.name.substring(7)) }
                val tmpDb = File(tmp, "filaments.db")
                z.getInputStream(names["filaments.db"]!!).use { src -> FileOutputStream(tmpDb).use { src.copyTo(it) } }
                val src = try { openFile(tmpDb.path) } catch (e: Exception) { throw BackupError("Database in de back-up is niet te openen: ${e.message}") }
                try {
                    try {
                        if (src.scalar("PRAGMA integrity_check")?.toString() != "ok") throw BackupError("Database in de back-up is beschadigd")
                        val tbls = src.query("SELECT name FROM sqlite_master WHERE type = 'table'").map { it.string("name") }.toSet()
                        if (!tbls.containsAll(listOf("filaments", "schema_version"))) throw BackupError("Geen database van Filament-wiel")
                    } catch (e: BackupError) { throw e } catch (e: Exception) { throw BackupError("Database in de back-up is niet te openen: ${e.message}") }
                    val schema = (src.scalar("SELECT MAX(version) FROM schema_version") as Number?)?.toInt() ?: 0
                    if (schema > Migrator.latest) throw BackupError("Back-up komt uit een nieuwere versie van de app (schema $schema); werk de app eerst bij")
                    Migrator.migrate(src)
                    val safety = create("voor-terugzetten", keepAuto = keepAuto)
                    synchronized(lock) {
                        copyRows(src, db)
                        photosDir.mkdirs()
                        val keep = HashSet<String>()
                        for (info in pics) {
                            val name = info.name.substring(7)
                            keep += name
                            val part = File(photosDir, ".$name.part")
                            z.getInputStream(info).use { s -> FileOutputStream(part).use { s.copyTo(it) } }
                            if (!part.renameTo(File(photosDir, name))) { File(photosDir, name).delete(); part.renameTo(File(photosDir, name)) }
                        }
                        for (p in photoFiles()) if (p.name !in keep) p.delete()
                    }
                    val c = counts(db)
                    return linkedMapOf("safety" to safety?.get("name"), "from" to manifest["created_at"], "version" to manifest["version"],
                        "schema" to Migrator.currentVersion(db).toLong(), "counts" to LinkedHashMap(c).apply { put("photos", pics.size.toLong()) })
                } finally { src.close() }
            }
        } finally { tmp.deleteRecursively() }
    }
}
