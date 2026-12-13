package nl.filamentwiel.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import nl.filamentwiel.core.api.ApiRequest
import nl.filamentwiel.core.api.FileResponse
import nl.filamentwiel.core.api.JSON
import nl.filamentwiel.core.api.LocalApi
import nl.filamentwiel.core.api.Settings
import nl.filamentwiel.core.db.JdbcSql
import nl.filamentwiel.core.db.Migrator
import nl.filamentwiel.core.sync.HttpResult
import nl.filamentwiel.core.sync.Replica
import nl.filamentwiel.core.sync.SyncClient
import nl.filamentwiel.core.sync.Transport
import java.io.File
import java.io.IOException
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Offline kopie ↔ server. De "server" is hier een tweede LocalApi met dezelfde API als de echte server. */
class SyncTest {
    private val tmp: File = Files.createTempDirectory("sync").toFile()

    @AfterTest fun cleanup() { tmp.deleteRecursively() }

    /** Server zoals app/main.py: X-Op-Id wordt maar één keer uitgevoerd; snapshot = kopie van de database. */
    inner class FakeServer : Transport {
        val db: JdbcSql = JdbcSql.open(File(tmp, "server.db").path).also { Migrator.migrate(it) }
        val api = LocalApi(db, Settings(appVersion = "1.26.0", dataDir = File(tmp, "server"), mode = null))
        private val seen = HashMap<String, HttpResult>()
        var offline = false
        var dropResponses = 0
        var status: Int? = null
        val calls = mutableListOf<String>()
        private var n = 0

        override fun send(method: String, pathAndQuery: String, body: ByteArray?, contentType: String?, headers: Map<String, String>): HttpResult {
            if (offline) throw IOException("geen netwerk")
            status?.let { return HttpResult(it, """{"detail":"Niet ingelogd"}""".toByteArray()) }
            calls += "$method $pathAndQuery"
            val opId = headers["X-Op-Id"]
            if (opId != null) seen[opId]?.let { return it }
            if (pathAndQuery == "/api/sync/snapshot") {
                val f = File(tmp, "snap-${n++}.db")
                db.exec("VACUUM INTO '${f.path}'")
                return HttpResult(200, f.readBytes(), mapOf("x-schema-version" to Migrator.latest.toString()))
            }
            val resp = api.handle(ApiRequest.of(method, pathAndQuery, body, contentType))
            val r = HttpResult(resp.status, if (resp is FileResponse) resp.file.readBytes() else resp.body, mapOf("content-type" to resp.contentType))
            if (opId != null && r.status < 500) seen[opId] = r
            if (dropResponses > 0) { dropResponses--; throw IOException("verbinding weg na verwerken") }
            return r
        }

        fun call(method: String, url: String, json: String? = null) = api.handle(ApiRequest.of(method, url, json?.toByteArray(), json?.let { "application/json" }))
        fun ids(sql: String) = db.query(sql).map { it[0].toString() }
    }

    private fun replica() = Replica(File(tmp, "copy"), { f -> JdbcSql.open(f.path).also { Migrator.migrate(it) } },
        { d, o -> LocalApi(d, Settings(appVersion = "0.7.0", dataDir = File(tmp, "copy"), mode = "copy"), outbox = o) },
        JdbcSql.open(File(tmp, "outbox.db").path))

    private fun LocalApi.call(method: String, url: String, json: String? = null) =
        handle(ApiRequest.of(method, url, json?.toByteArray(), json?.let { "application/json" }))

    private fun fil(id: String?, color: String = "Zwart") =
        """{${id?.let { "\"id\":\"$it\"," } ?: ""}"brand":"eSun","material":"PETG","color_name":"$color","color_hex":"#1a1a1a"}"""

    private fun obj(text: String) = JSON.parseToJsonElement(text).jsonObject

    @Test fun firstPullAndOfflineChangesReachTheServer() {
        val server = FakeServer()
        assertEquals(201, server.call("POST", "/api/filaments", fil("F001")).status)
        assertEquals(201, server.call("POST", "/api/filaments/F001/spools", """{"remaining":700,"net_weight":1000}""").status)
        val r = replica()
        assertFalse(r.ready)
        val first = r.sync(server)
        assertTrue(first.ok && first.pulled, first.toString())
        assertTrue(r.ready)
        assertEquals("F001", obj(r.api().call("GET", "/api/filaments/F001").text)["id"]!!.jsonPrimitive.content)

        // Offline: nieuw filament F002 met spool, F001 bewerken, gewicht van spool 1.
        val phone = r.api()
        assertEquals(201, phone.call("POST", "/api/filaments", fil("F002", "Rood")).status)
        val spool = obj(phone.call("POST", "/api/filaments/F002/spools", """{"remaining":900,"net_weight":1000}""").text)["id"]!!.jsonPrimitive.content
        assertEquals("2", spool)
        val f1 = obj(phone.call("GET", "/api/filaments/F001").text)
        assertEquals(200, phone.call("PUT", "/api/filaments/F001", fil("F001", "Diepzwart")).status, f1.toString())
        assertEquals(200, phone.call("POST", "/api/spools/1/use", """{"grams":50}""").status)
        assertEquals(200, phone.call("POST", "/api/spools/$spool/use", """{"grams":100}""").status)
        assertEquals(5, r.outbox.count)
        // Niet in de wachtrij: alleen-lezen POST, en back-ups zijn geblokkeerd.
        phone.call("POST", "/api/advice", """{"purpose":"buiten"}""")
        assertEquals(409, phone.call("POST", "/api/backups").status)
        assertEquals(5, r.outbox.count)
        assertEquals(5L, obj(phone.call("GET", "/api/sync/status").text)["pending"]!!.jsonPrimitive.content.toLong())

        // Intussen op de pc: ook een F002 en een tweede spool bij F001.
        assertEquals(201, server.call("POST", "/api/filaments", fil("F002", "Blauw")).status)
        assertEquals(201, server.call("POST", "/api/filaments/F001/spools", """{"remaining":1000,"net_weight":1000}""").status)

        val rep = r.sync(server)
        assertTrue(rep.ok && rep.pulled, rep.toString())
        assertEquals(5, rep.sent)
        assertEquals(0, r.outbox.count)
        assertEquals(listOf("F001", "F002", "F003"), server.ids("SELECT id FROM filaments ORDER BY id"))
        assertEquals("Diepzwart", server.db.scalar("SELECT color_name FROM filaments WHERE id = 'F001'"))
        assertEquals("Rood", server.db.scalar("SELECT color_name FROM filaments WHERE id = 'F003'"))
        assertEquals("Blauw", server.db.scalar("SELECT color_name FROM filaments WHERE id = 'F002'"))
        // De spool van de telefoon heet op de server #3 en hoort bij F003; het verbruik ging naar die spool.
        assertEquals(listOf("1:F001:650", "2:F001:1000", "3:F003:800"),
            server.db.query("SELECT id, filament_id, remaining FROM spools ORDER BY id").map { "${it[0]}:${it[1]}:${it[2]}" })
        val problems = r.outbox.problems().map { it["text"].toString() }
        assertTrue(problems.any { "F002 heet op de server F003" in it }, problems.toString())
        assertTrue(problems.any { "Spool #2 heet op de server #3" in it }, problems.toString())
        // De kopie is nu gelijk aan de server.
        assertEquals(listOf("F001", "F002", "F003"),
            JSON.parseToJsonElement(r.api().call("GET", "/api/filaments").text).jsonArray.map { it.jsonObject["id"]!!.jsonPrimitive.content })
        assertEquals("3", r.outbox.meta("max_spool"))
    }

    @Test fun lostResponseIsNotAppliedTwice() {
        val server = FakeServer()
        server.call("POST", "/api/filaments", fil("F001"))
        server.call("POST", "/api/filaments/F001/spools", """{"remaining":700,"net_weight":1000}""")
        val r = replica()
        r.sync(server)
        r.api().call("POST", "/api/spools/1/use", """{"grams":100}""")
        r.api().call("POST", "/api/spools/1/use", """{"grams":10}""")
        server.dropResponses = 1
        val rep = r.sync(server)
        assertEquals(SyncClient.Stop.OFFLINE, rep.stop)
        assertEquals(2, r.outbox.count)
        assertEquals(600L, server.db.scalar("SELECT remaining FROM spools WHERE id = 1"))  // eerste wel verwerkt
        val again = r.sync(server)
        assertTrue(again.ok && again.pulled, again.toString())
        assertEquals(590L, server.db.scalar("SELECT remaining FROM spools WHERE id = 1"))  // niet nog eens 100 eraf
        assertEquals(590L, r.api().let { obj(it.call("GET", "/api/filaments/F001/spools").text.let { t -> "{\"a\":$t}" })["a"]!!.jsonArray[0].jsonObject["remaining"]!!.jsonPrimitive.content.toLong() })
    }

    @Test fun offlineAndLoginKeepTheQueue() {
        val server = FakeServer()
        server.call("POST", "/api/filaments", fil("F001"))
        val r = replica()
        r.sync(server)
        r.api().call("PUT", "/api/filaments/F001", fil("F001", "Grijs"))
        server.offline = true
        assertEquals(SyncClient.Stop.OFFLINE, r.sync(server).stop)
        server.offline = false; server.status = 401
        assertEquals(SyncClient.Stop.LOGIN, r.sync(server).stop)
        assertEquals(1, r.outbox.count)
        // De kopie is niet vervangen: de offline wijziging is nog zichtbaar.
        assertEquals("Grijs", obj(r.api().call("GET", "/api/filaments/F001").text)["color_name"]!!.jsonPrimitive.content)
        server.status = null
        assertTrue(r.sync(server).ok)
        assertEquals("Grijs", server.db.scalar("SELECT color_name FROM filaments WHERE id = 'F001'"))
    }

    @Test fun deletedOnServerIsReportedAndDependentsSkipped() {
        val server = FakeServer()
        server.call("POST", "/api/filaments", fil("F001"))
        server.call("POST", "/api/filaments", fil("F002"))
        val r = replica()
        r.sync(server)
        val phone = r.api()
        phone.call("PUT", "/api/filaments/F001", fil("F001", "Wit"))
        // Spool aan F001 (wordt op de server 404) en daarna gebruikt: dat moet worden overgeslagen, niet op een andere spool.
        val sid = obj(phone.call("POST", "/api/filaments/F001/spools", """{"remaining":500,"net_weight":1000}""").text)["id"]!!.jsonPrimitive.content
        phone.call("POST", "/api/spools/$sid/use", """{"grams":20}""")
        phone.call("PUT", "/api/filaments/F002", fil("F002", "Geel"))
        assertEquals(204, server.call("DELETE", "/api/filaments/F001").status)
        server.call("POST", "/api/filaments/F002/spools", """{"remaining":300,"net_weight":1000}""")  // krijgt nummer 1 op de server

        val rep = r.sync(server)
        assertTrue(rep.ok && rep.pulled, rep.toString())
        assertEquals(1, rep.sent); assertEquals(3, rep.failed)
        assertEquals("Geel", server.db.scalar("SELECT color_name FROM filaments WHERE id = 'F002'"))
        assertEquals(300L, server.db.scalar("SELECT remaining FROM spools WHERE id = 1"))  // niet aangeraakt
        val problems = r.outbox.problems().map { it["text"].toString() }
        assertEquals(3, problems.size, problems.toString())
        assertTrue(problems[0].startsWith("Niet naar de server gestuurd: filament F001 bewerken"), problems[0])
        assertTrue(problems[2].startsWith("Niet naar de server gestuurd: spool #$sid"), problems[2])
        assertEquals(204, r.api().call("DELETE", "/api/sync/problems").status)
        assertTrue(r.outbox.problems().isEmpty())
    }

    @Test fun historyRestoreFromOfflineVersionIsNotGuessed() {
        val server = FakeServer()
        server.call("POST", "/api/filaments", fil("F001"))
        val r = replica()
        r.sync(server)
        val phone = r.api()
        for (t in listOf(230, 240)) phone.call("PUT", "/api/filaments/F001", fil("F001").dropLast(1) + ""","nozzle_temp":$t}""")
        val hist = JSON.parseToJsonElement(phone.call("GET", "/api/filaments/F001/history").text)
        val entries = (hist as? JsonArray) ?: (hist as JsonObject).values.first { it is JsonArray }.jsonArray
        val max = r.outbox.meta("max_history")!!.toLong()
        val offline = entries.map { it.jsonObject["id"]!!.jsonPrimitive.content.toLong() }.filter { it > max }.sorted()
        assertTrue(offline.any { phone.call("POST", "/api/history/$it/restore").status == 200 }, entries.toString())
        val rep = r.sync(server)
        assertTrue(rep.ok, rep.toString())
        assertTrue(r.outbox.problems().any { "offline is ontstaan" in it["text"].toString() }, r.outbox.problems().toString())
        assertFalse(server.calls.any { it.contains("/restore") })
    }

    @Test fun recordsOnlyRealChanges() {
        val server = FakeServer()
        val r = replica()
        r.sync(server)
        val phone = r.api()
        phone.call("POST", "/api/scan", """{"uid":"04A1B2C3"}""")
        phone.handle(ApiRequest.of("POST", "/api/import?dry_run=true", "x".toByteArray(), "multipart/form-data; boundary=x"))
        assertEquals(0, r.outbox.count)
        phone.call("PUT", "/api/settings", """{"low_stock":200}""")
        assertEquals(1, r.outbox.count)
        assertEquals("copy", obj(phone.call("GET", "/api/session").text)["mode"]!!.jsonPrimitive.content)
    }
}
