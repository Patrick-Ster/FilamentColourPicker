package nl.filamentwiel.core

import nl.filamentwiel.core.db.JdbcSql
import nl.filamentwiel.core.db.Migrator
import nl.filamentwiel.core.model.Backup
import java.nio.file.Files
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.test.Test
import kotlin.test.assertEquals

class BackupTest {
    /** Back-ups uit dezelfde seconde krijgen over alle soorten heen een oplopend volgnummer. */
    @Test fun sameSecondAcrossKinds() {
        val root = Files.createTempDirectory("fw-backup").toFile()
        try {
            JdbcSql.open(java.io.File(root, "filaments.db").path).use { db ->
                Migrator.migrate(db)
                val t = ZonedDateTime.of(2026, 12, 13, 4, 19, 31, 0, ZoneId.of("Europe/Amsterdam"))
                val b = Backup(db, { JdbcSql.openPlain(it) }, java.io.File(root, "photos").apply { mkdirs() },
                    java.io.File(root, "backups"), "test", { t })
                val names = listOf("voor-import", "handmatig", "auto").map { b.create(it)!!["name"] as String }
                assertEquals(listOf("filament-wiel-20261213-041931-voor-import.zip", "filament-wiel-20261213-041931-2-handmatig.zip",
                    "filament-wiel-20261213-041931-3-auto.zip"), names)
                assertEquals(names.reversed(), b.list().map { it["name"] })
            }
        } finally { root.deleteRecursively() }
    }
}
