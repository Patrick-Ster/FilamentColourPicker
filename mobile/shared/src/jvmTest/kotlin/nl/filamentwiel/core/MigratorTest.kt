package nl.filamentwiel.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import nl.filamentwiel.core.db.JdbcSql
import nl.filamentwiel.core.db.Migration
import nl.filamentwiel.core.db.Migrator
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class MigratorTest {
    private fun schema(db: JdbcSql): List<List<String?>> =
        db.query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
            .map { r -> listOf(r.string("type"), r.string("name"), r.string("tbl_name"), r.string("sql")) }

    @Test fun schemaIsIdenticalToServer() {
        val snap = Json.parseToJsonElement(javaClass.getResource("/server-schema.json")!!.readText()).jsonObject
        val expected = snap["objects"]!!.jsonArray.map { o -> o.jsonArray.map { it.jsonPrimitive.contentOrNullSafe() } }
        JdbcSql.open(":memory:").use { db ->
            val v = Migrator.migrate(db)
            assertEquals(snap["version"]!!.jsonPrimitive.int, v)
            assertEquals(Migrator.latest, v)
            val actual = schema(db)
            assertEquals(expected.size, actual.size, "aantal tabellen/indexen")
            expected.zip(actual).forEach { (e, a) -> assertEquals(e, a) }
        }
    }

    @Test fun migrateTwiceDoesNothing() {
        JdbcSql.open(":memory:").use { db ->
            Migrator.migrate(db)
            val before = schema(db)
            assertEquals(Migrator.latest, Migrator.migrate(db))
            assertEquals(before, schema(db))
            assertEquals(Migrator.latest.toLong(), db.scalar("SELECT COUNT(*) FROM schema_version"))
        }
    }

    @Test fun failedMigrationRollsBack() {
        JdbcSql.open(":memory:").use { db ->
            val bad = listOf(Migration(1, "1_x.sql", "CREATE TABLE a (x INTEGER);\nINSERT INTO nope VALUES (1);\n"))
            assertFailsWith<Exception> { Migrator.migrate(db, bad) }
            assertEquals(0, Migrator.currentVersion(db))
            assertTrue(db.query("SELECT name FROM sqlite_master WHERE name = 'a'").isEmpty())
        }
    }

    @Test fun newerDatabaseIsRefused() {
        JdbcSql.open(":memory:").use { db ->
            Migrator.migrate(db)
            db.exec("INSERT INTO schema_version (version) VALUES (?)", Migrator.latest + 1)
            val e = assertFailsWith<IllegalStateException> { Migrator.migrate(db) }
            assertTrue("nieuwere versie" in e.message!!)
        }
    }

    @Test fun splitLikeServer() {
        val sql = "-- kop\nCREATE TABLE t (\n  a TEXT DEFAULT 'x;y', -- uitleg; met puntkomma\n  b INTEGER\n);\nINSERT INTO t (a) VALUES ('it''s');\n\n"
        assertEquals(
            listOf("CREATE TABLE t (\n  a TEXT DEFAULT 'x;y', -- uitleg; met puntkomma\n  b INTEGER\n);", "INSERT INTO t (a) VALUES ('it''s');"),
            Migrator.splitSql(sql),
        )
    }

    private fun kotlinx.serialization.json.JsonPrimitive.contentOrNullSafe(): String? = if (this is kotlinx.serialization.json.JsonNull) null else content
}
