package nl.filamentwiel.core.sync

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import nl.filamentwiel.core.api.JSON
import nl.filamentwiel.core.db.Migrator
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL

/** Antwoord van de server; kopregels met kleine letters als sleutel. */
class HttpResult(val status: Int, val body: ByteArray, val headers: Map<String, String> = emptyMap()) {
    val text: String get() = body.decodeToString()

    /** De "detail" uit een FastAPI-foutmelding, of de tekst zelf. */
    fun detail(): String = try {
        when (val d = (JSON.parseToJsonElement(text) as? JsonObject)?.get("detail")) {
            is JsonPrimitive -> d.contentOrNull ?: "fout $status"
            null -> "fout $status"
            else -> "ongeldige invoer"
        }
    } catch (e: Exception) { "fout $status" }
}

/** Verbinding met de server. Gooit [IOException] als de server niet bereikbaar is. */
fun interface Transport {
    fun send(method: String, pathAndQuery: String, body: ByteArray?, contentType: String?, headers: Map<String, String>): HttpResult
}

/** HTTP naar de echte server, met de inlogcookie van de WebView. Volgt geen doorverwijzingen (= inlogscherm). */
class UrlTransport(
    private val base: String,
    private val cookie: () -> String? = { null },
    private val connectMs: Int = 5000,
    private val readMs: Int = 60000,
) : Transport {
    override fun send(method: String, pathAndQuery: String, body: ByteArray?, contentType: String?, headers: Map<String, String>): HttpResult {
        val conn = URL(base.trimEnd('/') + pathAndQuery).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = method
            conn.connectTimeout = connectMs
            conn.readTimeout = readMs
            conn.instanceFollowRedirects = false
            conn.setRequestProperty("Accept", "application/json")
            cookie()?.takeIf { it.isNotBlank() }?.let { conn.setRequestProperty("Cookie", it) }
            headers.forEach { (k, v) -> conn.setRequestProperty(k, v) }
            if (body != null && method != "GET") {
                conn.doOutput = true
                contentType?.let { conn.setRequestProperty("Content-Type", it) }
                conn.setFixedLengthStreamingMode(body.size)
                conn.outputStream.use { it.write(body) }
            }
            val status = conn.responseCode
            val stream = if (status >= 400) conn.errorStream else conn.inputStream
            val bytes = stream?.use { it.readBytes() } ?: ByteArray(0)
            val h = conn.headerFields.filterKeys { it != null }.mapKeys { it.key.lowercase() }.mapValues { it.value.joinToString(",") }
            return HttpResult(status, bytes, h)
        } finally {
            conn.disconnect()
        }
    }
}

class SyncError(message: String) : Exception(message)

/**
 * Stuurt de wachtrij ([Outbox]) naar de server en haalt een nieuwe kopie op.
 *
 * Volgorde blijft gelijk. Nummers die de server zelf toekent (nieuw filament, spool, printopdracht) kunnen
 * afwijken van de nummers op de telefoon; latere wijzigingen worden dan omgezet. Een wijziging die de server
 * weigert (bv. het filament is intussen op de pc verwijderd) wordt overgeslagen en gemeld.
 */
class SyncClient(private val outbox: Outbox, private val transport: Transport) {
    enum class Stop { OFFLINE, LOGIN, SERVER }

    data class Push(val sent: Int, val failed: Int, val stop: Stop? = null, val error: String? = null)

    private class Skip(val why: String) : Exception(why)

    fun push(): Push {
        var sent = 0; var failed = 0
        for (op in outbox.ops()) {
            val label = label(op)
            val prepared = try { prepare(op) } catch (e: Skip) {
                outbox.transaction { fail(op, "$label: ${e.why}") }; failed++; continue
            }
            val res = try {
                transport.send(op.method, prepared.first, prepared.second, op.contentType, mapOf("X-Op-Id" to op.opId))
            } catch (e: IOException) {
                return Push(sent, failed, Stop.OFFLINE, e.message)
            }
            when {
                res.status in 300..399 || res.status == 401 || res.status == 403 -> return Push(sent, failed, Stop.LOGIN, res.detail())
                res.status >= 500 -> {
                    // Een server die steeds dezelfde wijziging niet kan verwerken mag de rest niet blokkeren.
                    val tries = (outbox.meta("tries:${op.opId}")?.toIntOrNull() ?: 0) + 1
                    if (tries < MAX_TRIES) { outbox.meta("tries:${op.opId}", tries.toString()); return Push(sent, failed, Stop.SERVER, res.detail()) }
                    outbox.transaction { fail(op, "$label: ${res.detail()}") }; failed++
                }
                res.status in 200..299 -> { outbox.transaction { done(op, res) }; sent++ }
                res.status == 409 && op.kind == "filament" && hasId(prepared.second) -> {
                    // Het nummer is op de server al bezet (intussen op de pc aangemaakt): laat de server kiezen.
                    val retry = try {
                        transport.send(op.method, prepared.first, withoutId(prepared.second!!), op.contentType, mapOf("X-Op-Id" to op.opId + "-auto"))
                    } catch (e: IOException) {
                        return Push(sent, failed, Stop.OFFLINE, e.message)
                    }
                    if (retry.status in 200..299) { outbox.transaction { done(op, retry) }; sent++ }
                    else if (retry.status >= 500 || retry.status == 401 || retry.status == 403 || retry.status in 300..399) return Push(sent, failed, Stop.SERVER, retry.detail())
                    else { outbox.transaction { fail(op, "$label: ${retry.detail()}") }; failed++ }
                }
                else -> { outbox.transaction { fail(op, "$label: ${res.detail()}") }; failed++ }
            }
        }
        return Push(sent, failed)
    }

    private fun done(op: Outbox.Op, res: HttpResult) {
        if (op.kind != null && op.localId != null) {
            val server = try { ((JSON.parseToJsonElement(res.text) as? JsonObject)?.get("id") as? JsonPrimitive)?.contentOrNull } catch (e: Exception) { null }
            outbox.map(op.kind, op.localId, server ?: op.localId)
            if (server != null && server != op.localId) when (op.kind) {
                "filament" -> outbox.problem("Nieuw filament ${op.localId} heet op de server $server (het nummer was al bezet). Pas het nummer op het sample aan.")
                "spool" -> outbox.problem("Spool #${op.localId} heet op de server #$server.")
            }
        }
        outbox.meta("tries:${op.opId}", null)
        outbox.remove(op.seq)
    }

    private fun fail(op: Outbox.Op, text: String) {
        if (op.kind != null && op.localId != null) outbox.map(op.kind, op.localId, null)
        outbox.problem("Niet naar de server gestuurd: $text")
        outbox.meta("tries:${op.opId}", null)
        outbox.remove(op.seq)
    }

    // ---------- nummers omzetten ----------
    private fun resolve(kind: String, local: String): String {
        val (known, server) = outbox.mapped(kind, local)
        if (known) return server ?: throw Skip(if (kind == "filament") "filament $local is niet op de server aangemaakt" else "het hoort bij iets dat niet op de server is aangemaakt")
        if (kind != "filament") {
            // Een nummer boven het hoogste uit de kopie is offline gemaakt, maar zonder bekende aanmaak: niet gokken.
            val max = outbox.meta("max_$kind")?.toLongOrNull(); val n = local.toLongOrNull()
            if (max != null && n != null && n > max) throw Skip("onbekend nummer $local")
        }
        return local
    }

    private fun prepare(op: Outbox.Op): Pair<String, ByteArray?> {
        var path = op.path
        Regex("^/api/history/(\\d+)/restore$").matchEntire(path)?.let { m ->
            val max = outbox.meta("max_history")?.toLongOrNull()
            if (max != null && m.groupValues[1].toLong() > max) throw Skip("een versie die offline is ontstaan kan niet op de server worden teruggezet")
        }
        var renamedFrom: String? = null
        for ((re, kind) in PATHS) {
            val m = re.matchEntire(path) ?: continue
            val local = m.groupValues[1]
            if (kind == "filament") renamedFrom = local
            path = path.substring(0, m.groups[1]!!.range.first) + resolve(kind, local) + path.substring(m.groups[1]!!.range.last + 1)
            break
        }
        var body = op.body
        if (body != null && op.contentType?.startsWith("application/json") == true) {
            val el = try { JSON.parseToJsonElement(body.decodeToString()) } catch (e: Exception) { null }
            if (el != null) {
                var out = rewrite(el)
                // PUT /api/filaments/{fid} met "id": dezelfde id = niet hernoemen → ook omzetten.
                if (op.method == "PUT" && renamedFrom != null && out is JsonObject && (out["id"] as? JsonPrimitive)?.contentOrNull == renamedFrom) {
                    out = JsonObject(out + ("id" to JsonPrimitive(resolve("filament", renamedFrom))))
                }
                body = JSON.encodeToString(JsonElement.serializer(), out).encodeToByteArray()
            }
        }
        val encoded = URI(null, null, path, null).rawPath
        return (encoded + if (op.query.isNotEmpty()) "?${op.query}" else "") to body
    }

    private fun rewrite(el: JsonElement): JsonElement = when (el) {
        is JsonObject -> JsonObject(el.mapValues { (k, v) ->
            val kind = KEYS[k]
            if (kind != null && v is JsonPrimitive && v.contentOrNull != null) {
                val server = resolve(kind, v.content)
                if (kind == "filament") JsonPrimitive(server) else JsonPrimitive(server.toLongOrNull() ?: return@mapValues v)
            } else rewrite(v)
        })
        is JsonArray -> JsonArray(el.map(::rewrite))
        else -> el
    }

    private fun hasId(body: ByteArray?): Boolean = try {
        body != null && ((JSON.parseToJsonElement(body.decodeToString()) as? JsonObject)?.get("id") as? JsonPrimitive)?.contentOrNull != null
    } catch (e: Exception) { false }

    private fun withoutId(body: ByteArray): ByteArray {
        val o = JSON.parseToJsonElement(body.decodeToString()) as JsonObject
        return JSON.encodeToString(JsonElement.serializer(), JsonObject(o - "id")).encodeToByteArray()
    }

    // ---------- kopie en foto's ophalen ----------
    /** Haalt de database van de server op in [dest]. Geeft de schemaversie terug. */
    fun fetchSnapshot(dest: File): Int {
        val res = try { transport.send("GET", "/api/sync/snapshot", null, null, emptyMap()) } catch (e: IOException) {
            throw SyncError("Server niet bereikbaar: ${e.message ?: e.javaClass.simpleName}")
        }
        if (res.status == 404) throw SyncError("De server is te oud voor synchroniseren: werk hem bij naar 1.26.0 of nieuwer")
        if (res.status != 200) throw SyncError("Kopie ophalen mislukt: ${res.detail()}")
        val version = res.headers["x-schema-version"]?.toIntOrNull() ?: throw SyncError("Kopie ophalen mislukt: geen schemaversie")
        if (version > Migrator.latest) throw SyncError("De server is nieuwer dan de app: werk de app bij")
        if (res.body.size < 16 || !res.body.copyOfRange(0, 15).decodeToString().startsWith("SQLite format 3")) throw SyncError("Kopie ophalen mislukt: geen database")
        dest.parentFile?.mkdirs()
        dest.writeBytes(res.body)
        return version
    }

    /** Haalt ontbrekende foto's op. Geeft het aantal nieuw opgehaalde terug; een mislukte foto slaat hij over. */
    fun fetchPhotos(names: Collection<String>, dir: File): Int {
        dir.mkdirs()
        var n = 0
        for (name in names) {
            if (!PHOTO_NAME.matches(name) || File(dir, name).exists()) continue
            val res = try { transport.send("GET", "/photos/$name", null, null, emptyMap()) } catch (e: IOException) { break }
            if (res.status != 200) continue
            val tmp = File(dir, "$name.part")
            tmp.writeBytes(res.body)
            if (tmp.renameTo(File(dir, name))) n++ else tmp.delete()
        }
        return n
    }

    companion object {
        const val MAX_TRIES = 5
        val PHOTO_NAME = Regex("^[A-Za-z0-9_-]{1,80}\\.(jpg|jpeg|png|webp)$")

        private val PATHS = listOf(
            Regex("^/api/filaments/([^/]+)(/.*)?$") to "filament",
            Regex("^/api/shopping/([^/]+)$") to "filament",
            Regex("^/api/spools/(\\d+)(/.*)?$") to "spool",
            Regex("^/api/jobs/(\\d+)(/.*)?$") to "job",
        )
        private val KEYS = mapOf("filament_id" to "filament", "spool_id" to "spool", "job_id" to "job")

        /** Korte omschrijving voor meldingen. */
        fun label(op: Outbox.Op): String {
            val p = op.path
            Regex("^/api/filaments/([^/]+)$").matchEntire(p)?.let { m ->
                return when (op.method) { "DELETE" -> "filament ${m.groupValues[1]} verwijderen"; else -> "filament ${m.groupValues[1]} bewerken" }
            }
            Regex("^/api/filaments/([^/]+)/spools$").matchEntire(p)?.let { return "spool toevoegen aan ${it.groupValues[1]}" }
            Regex("^/api/filaments/([^/]+)/").find(p)?.let { return "filament ${it.groupValues[1]}" }
            Regex("^/api/spools/(\\d+)").find(p)?.let { return "spool #${it.groupValues[1]}" }
            Regex("^/api/jobs/(\\d+)").find(p)?.let { return "printopdracht ${it.groupValues[1]}" }
            return when {
                p == "/api/filaments" -> "nieuw filament ${op.localId ?: ""}".trim()
                p == "/api/jobs" -> "nieuwe printopdracht"
                p == "/api/settings" -> "instellingen"
                p == "/api/usage" -> "verbruik"
                p == "/api/import" -> "import"
                p.startsWith("/api/tags") -> "tag"
                p.startsWith("/api/history") -> "versie terugzetten"
                else -> "${op.method} $p"
            }
        }
    }
}
