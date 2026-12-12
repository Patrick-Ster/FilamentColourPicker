package nl.filamentwiel.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.nio.file.Files

class LinksTest {
    @Test fun idFromQrContents() {
        assertEquals("F012", Links.idFrom("filamentwiel://f/F012"))
        assertEquals("F012", Links.idFrom("https://filament.voorbeeld.nl/f/F012"))
        assertEquals("F007", Links.idFrom("http://192.168.1.10:8090/f/f7?x=1"))
        assertEquals("F012", Links.idFrom(" f12 "))
        assertNull(Links.idFrom("https://voorbeeld.nl/fotos/F012x"))
        assertNull(Links.idFrom("hallo"))
        assertNull(Links.idFrom(null))
    }

    @Test fun sharedFilesStoreOpenAndCleanup() {
        val cache = Files.createTempDirectory("fw").toFile()
        val token = SharedFiles.store(cache, ByteArrayInputStream("; filament used [g] = 1".toByteArray()))
        assertTrue(Regex("^[0-9a-f]{32}$").matches(token))
        assertEquals("; filament used [g] = 1", SharedFiles.open(cache, token)!!.readText())
        assertNull(SharedFiles.open(cache, "../../etc/passwd"))
        assertNull(SharedFiles.open(cache, "0".repeat(32)))
        // ouder dan een uur: opgeruimd bij de volgende
        SharedFiles.open(cache, token)!!.setLastModified(System.currentTimeMillis() - 2 * 3_600_000)
        SharedFiles.store(cache, ByteArrayInputStream(ByteArray(1)))
        assertNull(SharedFiles.open(cache, token))
    }
}
