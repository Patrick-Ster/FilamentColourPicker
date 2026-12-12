package nl.filamentwiel.core

import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import nl.filamentwiel.core.api.ApiRequest
import nl.filamentwiel.core.api.JSON
import nl.filamentwiel.core.api.LocalApi
import nl.filamentwiel.core.api.Settings
import nl.filamentwiel.core.db.JdbcSql
import nl.filamentwiel.core.db.Migrator
import nl.filamentwiel.core.model.Ids
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class LocalApiTest {
    private fun api(block: (LocalApi, JdbcSql) -> Unit) = JdbcSql.open(":memory:").use { db ->
        Migrator.migrate(db)
        block(LocalApi(db, Settings(appVersion = "0.3.0")), db)
    }

    private fun LocalApi.get(url: String) = handle(ApiRequest.of("GET", url)).let { it.status to JSON.parseToJsonElement(it.text).jsonObject }

    private fun addFilament(db: JdbcSql, id: String) = db.exec(
        "INSERT INTO filaments (id, brand, material, color_name, color_hex, created_at, updated_at) VALUES (?, 'Merk', 'PLA', 'Rood', '#FF0000', '2026-01-01', '2026-01-01')", id)

    @Test fun nextId() = api { api, db ->
        assertEquals("F001", api.get("/api/next-id").second["id"]!!.jsonPrimitive.content)
        addFilament(db, "F007")
        assertEquals("F008", api.get("/api/next-id").second["id"]!!.jsonPrimitive.content)
        addFilament(db, "F999")
        val (status, body) = api.get("/api/next-id")
        assertEquals(409, status)
        assertEquals("Alle ID's tot F999 zijn in gebruik", body["detail"]!!.jsonPrimitive.content)
    }

    @Test fun session() = api { api, _ ->
        val (status, body) = api.get("/api/session")
        assertEquals(200, status)
        assertEquals("0.3.0", body["version"]!!.jsonPrimitive.content)
        assertEquals("0.4", body["default_nozzle"]!!.jsonPrimitive.content)
        assertEquals("90", body["dry_days"]!!.jsonObject["PLA"]!!.toString())
        assertEquals("local", body["mode"]!!.jsonPrimitive.content)
    }

    @Test fun unknownRoutesLikeFastApi() = api { api, _ ->
        assertEquals(404 to "Not Found", api.get("/api/bestaat-niet").let { it.first to it.second["detail"]!!.jsonPrimitive.content })
        val r = api.handle(ApiRequest.of("DELETE", "/api/next-id"))
        assertEquals(405, r.status)
    }

    @Test fun queryParsing() {
        val r = ApiRequest.of("get", "/api/match?hex=%23FF0000&q=silk+rood&q=2")
        assertEquals("GET", r.method)
        assertEquals("/api/match", r.path)
        assertEquals("#FF0000", r.q("hex"))
        assertEquals(listOf("silk rood", "2"), r.query["q"])
    }

    @Test fun ids() {
        assertEquals("F012", Ids.normalize(" f 012 "))
        assertEquals("F012", Ids.normalize("F12"))
        assertNull(Ids.normalize("G12"))
        assertNull(Ids.normalize("F1000"))
    }

    @Test fun labelsInAppUseAppLink() = api { api, db ->
        addFilament(db, "F001")
        val req = ApiRequest.of("GET", "/labels").also { it.origin = "https://appassets.androidplatform.net" }
        val page = api.handle(req).text
        kotlin.test.assertTrue("filamentwiel://f/F012" in page && "value=\"filamentwiel:/\"" in page, "app-link in de labelpagina")
        // met een eigen openbaar adres (Instellingen) geldt dat adres
        api.handle(ApiRequest.of("PUT", "/api/settings", body = "{\"public_url\":\"https://filament.voorbeeld.nl\"}".toByteArray(), contentType = "application/json"))
        val page2 = api.handle(ApiRequest.of("GET", "/labels").also { it.origin = "https://appassets.androidplatform.net" }).text
        kotlin.test.assertTrue("value=\"https://filament.voorbeeld.nl\"" in page2 && "filamentwiel://" !in page2)
    }
}
