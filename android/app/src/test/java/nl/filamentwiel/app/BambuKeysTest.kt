package nl.filamentwiel.app

import org.junit.Assert.assertEquals
import org.junit.Test

class BambuKeysTest {
    // Verwachte waarden berekend met app/bambu.py keys() op de server.
    @Test
    fun keysMatchServer() {
        val keys = BambuKeys.keys(BambuKeys.hex("75886B1D")).map(BambuKeys::toHex)
        assertEquals(16, keys.size)
        assertEquals(listOf("6E5B0EC6EF7C", "4CE96076285F", "0B0373BE835B", "906B2736C958", "0A7C3AA6E3CB"), keys.take(5))
    }

    @Test
    fun lastSector() {
        assertEquals("FFA23477E0D9", BambuKeys.toHex(BambuKeys.keys(BambuKeys.hex("04A1B2C3"))[15]))
    }

    @Test
    fun hexRoundTrip() {
        assertEquals("00FF10A0", BambuKeys.toHex(BambuKeys.hex("00ff10a0")))
    }
}
