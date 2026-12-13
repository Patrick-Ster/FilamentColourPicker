package nl.filamentwiel.app

import org.junit.Assert.assertEquals
import org.junit.Test

class LangTest {
    @Test fun serverMessages() {
        assertEquals("Automatic backup failed: disk full", Lang.english("Automatische back-up mislukt: disk full"))
        assertEquals("Automatic backup has not run for 3 days", Lang.english("Automatische back-up liep al 3 dagen niet"))
        assertEquals("Login needed: open the app", Lang.english("Inloggen nodig: open de app"))
        // Per regel, met het adres ervoor (offline-scherm).
        assertEquals("http://192.168.1.20:8090: No response (time-out)\nNo address set",
            Lang.english("http://192.168.1.20:8090: Geen antwoord (time-out)\nGeen adres ingesteld"))
        assertEquals("iets onbekends", Lang.english("iets onbekends"))
    }

    @Test fun todayTextsInEnglish() {
        assertEquals("in ~1 day", Today.leftText(1, true))
        assertEquals("in ~3 weeks", Today.leftText(20, true))
        assertEquals("binnen een dag", Today.leftText(0))
        assertEquals("1 h 12 min left", Today.remainingText(72 * 60_000L, true))
        assertEquals("nog 8 min", Today.remainingText(8 * 60_000L))
        assertEquals("1.5 kg", Today.grams(1500.0, true))
        assertEquals("1,5 kg", Today.grams(1500.0))
    }
}
