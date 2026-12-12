package nl.filamentwiel.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerConfigTest {
    @Test
    fun lanAddressGetsHttpAndPort() {
        assertEquals("http://192.168.1.20:8090", ServerConfig.normalize("192.168.1.20"))
        assertEquals("http://192.168.1.20:8000", ServerConfig.normalize("192.168.1.20:8000/"))
        assertEquals("http://nas.local:8090", ServerConfig.normalize("nas.local"))
    }

    @Test
    fun publicAddressGetsHttps() {
        assertEquals("https://filament.voorbeeld.nl", ServerConfig.normalize("filament.voorbeeld.nl"))
        assertEquals("https://filament.voorbeeld.nl", ServerConfig.normalize(" https://Filament.Voorbeeld.nl/ "))
        assertEquals("https://filament.voorbeeld.nl", ServerConfig.normalize("https://filament.voorbeeld.nl/labels?x=1"))
    }

    @Test
    fun explicitSchemeIsKept() {
        assertEquals("http://filament.voorbeeld.nl:8090", ServerConfig.normalize("http://filament.voorbeeld.nl:8090"))
        assertEquals("https://192.168.1.20", ServerConfig.normalize("https://192.168.1.20:443"))
    }

    @Test
    fun invalidAddresses() {
        assertNull(ServerConfig.normalize(""))
        assertNull(ServerConfig.normalize("   "))
        assertNull(ServerConfig.normalize(null))
        assertNull(ServerConfig.normalize("ftp://server"))
        assertNull(ServerConfig.normalize("javascript:alert(1)"))
    }

    @Test
    fun privateHosts() {
        assertTrue(ServerConfig.isPrivateHost("10.0.0.5"))
        assertTrue(ServerConfig.isPrivateHost("172.20.1.1"))
        assertTrue(ServerConfig.isPrivateHost("100.100.1.1")) // Tailscale
        assertFalse(ServerConfig.isPrivateHost("172.40.1.1"))
        assertFalse(ServerConfig.isPrivateHost("8.8.8.8"))
        assertFalse(ServerConfig.isPrivateHost("filament.voorbeeld.nl"))
    }

    @Test
    fun originIgnoresPathAndDefaultPort() {
        assertEquals("https://a.nl", ServerConfig.originOf("https://A.nl:443/x/y"))
        assertEquals("http://1.2.3.4:8090", ServerConfig.originOf("http://1.2.3.4:8090/f/F001"))
    }
}
