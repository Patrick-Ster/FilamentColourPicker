package nl.filamentwiel.core.sync

import nl.filamentwiel.core.api.ApiRequest
import nl.filamentwiel.core.api.ApiResponse
import nl.filamentwiel.core.api.JSON
import nl.filamentwiel.core.db.Sql
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import java.net.URLEncoder
import java.time.Instant
import java.util.UUID

/**
 * Wijzigingen die op de telefoon zijn gedaan terwijl de server niet bereikbaar was (de offline kopie).
 * Ze staan in een eigen databasebestand, los van de kopie zelf, want die wordt bij elke synchronisatie
 * vervangen door de versie van de server.
 *
 * Per wijziging: de API-aanroep zoals de webapp hem deed (methode, pad, query, body) en een vast nummer
 * (X-Op-Id), zodat de server hem maar één keer uitvoert, ook als hij twee keer aankomt.
 */
class Outbox(private val db: Sql) {
    init {
        db.exec("CREATE TABLE IF NOT EXISTS ops (seq INTEGER PRIMARY KEY AUTOINCREMENT, op_id TEXT NOT NULL UNIQUE," +
            " method TEXT NOT NULL, path TEXT NOT NULL, query TEXT NOT NULL DEFAULT '', content_type TEXT, body BLOB," +
            " kind TEXT, local_id TEXT, at TEXT NOT NULL)")
        db.exec("CREATE TABLE IF NOT EXISTS idmap (kind TEXT NOT NULL, local TEXT NOT NULL, server TEXT, PRIMARY KEY (kind, local))")
        db.exec("CREATE TABLE IF NOT EXISTS problems (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, text TEXT NOT NULL)")
        db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)")
    }

    class Op(
        val seq: Long, val opId: String, val method: String, val path: String, val query: String,
        val contentType: String?, val body: ByteArray?, val kind: String?, val localId: String?,
    )

    val count: Int get() = (db.scalar("SELECT COUNT(*) FROM ops") as Long).toInt()

    fun ops(): List<Op> = db.query("SELECT * FROM ops ORDER BY seq").map {
        Op(it.long("seq")!!, it.string("op_id")!!, it.string("method")!!, it.string("path")!!, it.string("query") ?: "",
            it.string("content_type"), it.bytes("body"), it.string("kind"), it.string("local_id"))
    }

    fun remove(seq: Long) { db.exec("DELETE FROM ops WHERE seq = ?", seq) }

    /** Na een gelukte wijziging in de kopie: bewaren om later naar de server te sturen. */
    fun record(req: ApiRequest, resp: ApiResponse) {
        if (!recordable(req) || resp.status !in 200..299) return
        val kind = createdKind(req)
        val localId = kind?.let { createdId(resp) }
        db.insert("INSERT INTO ops (op_id, method, path, query, content_type, body, kind, local_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            "fw-" + UUID.randomUUID().toString(), req.method, req.path, encodeQuery(req.query), req.contentType, req.body,
            kind, localId, Instant.now().toString())
    }

    // ---------- nummers die de server anders toekent ----------
    /** null-server = de aanmaak is op de server mislukt: alles wat ernaar verwijst wordt overgeslagen. */
    fun map(kind: String, local: String, server: String?) {
        db.exec("INSERT OR REPLACE INTO idmap (kind, local, server) VALUES (?, ?, ?)", kind, local, server)
    }

    /** Pair(bekend, serverId). Niet bekend = bestond al in de kopie (zelfde nummer op de server). */
    fun mapped(kind: String, local: String): Pair<Boolean, String?> {
        val row = db.one("SELECT server FROM idmap WHERE kind = ? AND local = ?", kind, local) ?: return false to local
        return true to row.string("server")
    }

    fun clearMap() { db.exec("DELETE FROM idmap") }

    // ---------- meldingen voor de gebruiker ----------
    fun problem(text: String) { db.insert("INSERT INTO problems (at, text) VALUES (?, ?)", Instant.now().toString(), text) }
    fun problems(): List<Map<String, Any?>> = db.query("SELECT at, text FROM problems ORDER BY seq").map { it.toMap() }
    fun clearProblems() { db.exec("DELETE FROM problems") }

    fun meta(key: String): String? = db.one("SELECT value FROM meta WHERE key = ?", key)?.string("value")
    fun meta(key: String, value: String?) { db.exec("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", key, value) }

    fun <T> transaction(block: () -> T): T = db.transaction(block)

    companion object {
        private val MUTATING = setOf("POST", "PUT", "PATCH", "DELETE")

        /** Wat niet wordt nagestuurd: alleen-lezen POSTs, scans (oude meldingen), back-ups (staan op de server). */
        private val SKIP = listOf(Regex("^/api/scan$"), Regex("^/api/advice$"), Regex("^/api/backups(/.*)?$"), Regex("^/api/sync(/.*)?$"))

        /** In de offline kopie niet toegestaan: back-ups maken, terugzetten en verwijderen gebeurt op de server. */
        val BLOCKED = Regex("^/api/backups(/.*)?$")

        fun recordable(req: ApiRequest): Boolean {
            if (req.method !in MUTATING || SKIP.any { it.matches(req.path) }) return false
            if (req.path == "/api/import") return req.q("dry_run")?.lowercase() in setOf("false", "0", "no", "off")
            return true
        }

        /** Soort nummer dat deze aanroep aanmaakt (de server kiest zijn eigen nummer). */
        fun createdKind(req: ApiRequest): String? = when {
            req.method != "POST" -> null
            req.path == "/api/filaments" -> "filament"
            Regex("^/api/filaments/[^/]+/spools$").matches(req.path) -> "spool"
            req.path == "/api/jobs" -> "job"
            else -> null
        }

        fun createdId(resp: ApiResponse): String? = try {
            ((JSON.parseToJsonElement(resp.text) as? JsonObject)?.get("id") as? JsonPrimitive)?.contentOrNull
        } catch (e: Exception) { null }

        fun encodeQuery(q: Map<String, List<String>>): String = q.flatMap { (k, vs) ->
            vs.map { "${URLEncoder.encode(k, "UTF-8")}=${URLEncoder.encode(it, "UTF-8")}" }
        }.joinToString("&")
    }
}
