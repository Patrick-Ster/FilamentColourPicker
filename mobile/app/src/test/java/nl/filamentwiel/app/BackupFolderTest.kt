package nl.filamentwiel.app

import org.junit.Assert.assertEquals
import org.junit.Test

class BackupFolderTest {
    private val a1 = "filament-wiel-20261201-030000-auto.zip"
    private val a2 = "filament-wiel-20261202-030000-auto.zip"
    private val a3 = "filament-wiel-20261203-030000-auto.zip"
    private val h1 = "filament-wiel-20261130-101500-handmatig.zip"
    private val h2 = "filament-wiel-20261130-101500-2-handmatig.zip"

    @Test fun copiesMissingOnly() {
        val p = BackupFolder.plan(listOf(a2, a3, h1, "status.json", ".tmp-1"), listOf(a2, "foto.jpg"))
        assertEquals(listOf(h1, a3), p.copy) // op naam = op datum, oudste eerst
        assertEquals(emptyList<String>(), p.delete)
    }

    @Test fun prunesOnlyOwnAutoBackups() {
        // a1 is in de app al opgeruimd → ook in de map weg. Handmatige en vreemde bestanden blijven.
        val p = BackupFolder.plan(listOf(a2, a3), listOf(a1, a2, a3, h2, "filament-wiel-notes.zip", "x-auto.zip"))
        assertEquals(emptyList<String>(), p.copy)
        assertEquals(listOf(a1), p.delete)
    }
}
