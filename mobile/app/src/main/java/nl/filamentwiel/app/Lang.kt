package nl.filamentwiel.app

import android.content.Context

/**
 * Taal van de app-eigen teksten (meldingen, widget, verbindscherm, toasts). Volgt de taalkeuze van de
 * webapp: die meldt hem via FilamentAndroid.setLang (zie app/static/i18n.js); het verbindscherm heeft
 * een eigen knop. Standaard Nederlands, net als de webapp.
 */
object Lang {
    private const val PREFS = "lang"

    fun en(context: Context): Boolean =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("lang", "nl") == "en"

    /** Geeft true als de taal echt veranderde. */
    fun set(context: Context, lang: String): Boolean {
        val l = if (lang == "en") "en" else "nl"
        val p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (p.getString("lang", "nl") == l) return false
        p.edit().putString("lang", l).apply()
        return true
    }

    fun code(context: Context) = if (en(context)) "en" else "nl"

    /** Gekozen taal, of null als er nog nooit gekozen is (dan wint een keuze uit de webapp). */
    fun stored(context: Context): String? = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("lang", null)

    fun t(context: Context, nl: String, en: String) = if (en(context)) en else nl

    // Meldingen die de app-logica of de server in het Nederlands maakt (back-upstatus, verbindingsfouten).
    private val SERVER = listOf(
        "^Automatische back-up mislukt: (.*)$" to "Automatic backup failed: $1",
        "^Automatische back-up liep al (\\d+) dagen niet$" to "Automatic backup has not run for $1 days",
        "^Server niet bereikbaar: (.*)$" to "Server unreachable: $1",
        "^Server niet bereikbaar$" to "Server unreachable",
        "^Inloggen nodig: open de app$" to "Login needed: open the app",
        "^Server antwoordt met fout (\\d+)$" to "Server responds with error $1",
        "^De server antwoordt met fout (\\d+)$" to "The server responds with error $1",
        "^Onverwacht antwoord van de server$" to "Unexpected response from the server",
        "^Geen antwoord van de server \\(time-out\\)$" to "No response from the server (time-out)",
        "^Geen antwoord \\(time-out\\)$" to "No response (time-out)",
        "^Niet bereikbaar: (.*)$" to "Unreachable: $1",
        "^Fout (\\d+) in de app$" to "Error $1 in the app",
        "^Lokale gegevens: (.*)$" to "Local data: $1",
        "^Ongeldig adres$" to "Invalid address",
        "^Het adres stuurt door naar een andere pagina \\(inlogscherm van een proxy\\?\\)$" to "The address redirects to another page (a proxy login screen?)",
        "^Dit is geen Filament-wiel-server$" to "This is not a Filament wheel server",
        "^Adres onbekend \\(geen internet of typfout\\?\\)$" to "Unknown address (no internet or a typo?)",
        "^Beveiligde verbinding mislukt: (.*)$" to "Secure connection failed: $1",
        "^Geen adres ingesteld$" to "No address set",
        "^Geen toegang meer tot de map; kies hem opnieuw$" to "No access to the folder anymore; choose it again",
        "^Kan geen bestand maken in de map$" to "Cannot create a file in the folder",
        "^De back-up staat in de app\\.$" to "The backup is stored in the app.",
        "^De back-up staat in de back-upmap van de server\\.$" to "The backup is in the server's backup folder.",
    ).map { (re, en) -> Regex(re) to en }

    /** Zuiver (getest): bekende Nederlandse melding → Engels; anders ongewijzigd. Per regel. */
    fun english(text: String): String = text.lines().joinToString("\n") { line ->
        // "https://…: Geen antwoord (time-out)" — adres ervoor laten staan.
        val i = line.indexOf(": ")
        SERVER.firstNotNullOfOrNull { (re, en) -> re.matchEntire(line)?.let { line.replace(re, en) } }
            ?: if (i > 0 && line.startsWith("http")) line.substring(0, i + 2) + english(line.substring(i + 2)) else line
    }

    fun server(context: Context, text: String) = if (en(context)) english(text) else text
}
