package nl.filamentwiel.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.URL
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Twee adressen van dezelfde server: thuis (LAN, bv. http://192.168.1.20:8090) en extern
 * (PUBLIC_URL / cloudflared, bv. https://filament.voorbeeld.nl). Bij het openen probeert de app
 * eerst kort het thuisadres en valt anders terug op het externe.
 */
class ServerConfig(context: Context) {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences("server", Context.MODE_PRIVATE)

    var local: String?
        get() = prefs.getString("local", null)
        set(v) = prefs.edit().putString("local", v).apply()

    var remote: String?
        get() = prefs.getString("remote", null)
        set(v) = prefs.edit().putString("remote", v).apply()

    /** Het adres waarmee de app het laatst verbonden was. */
    var last: String?
        get() = prefs.getString("last", null)
        set(v) = prefs.edit().putString("last", v).apply()

    val isEmpty get() = local == null && remote == null

    /**
     * Waar de gegevens staan: in de app zelf ([LocalEngine], standaard) of op een eigen server.
     * Wie al een server had ingesteld (app 0.2 en ouder) blijft op de server.
     */
    var useLocal: Boolean
        get() = prefs.getString("mode", null)?.let { it == "local" } ?: isEmpty
        set(v) = prefs.edit().putString("mode", if (v) "local" else "server").apply()

    /**
     * Met een server: een kopie van de gegevens op de telefoon bijhouden, zodat de app zonder verbinding
     * blijft werken. Wijzigingen gaan later alsnog naar de server ([nl.filamentwiel.core.sync.Replica]).
     */
    var offlineCopy: Boolean
        get() = prefs.getBoolean("offline_copy", true)
        set(v) = prefs.edit().putBoolean("offline_copy", v).apply()

    /** Server gekozen maar nog geen adres: dan moet eerst het verbindscherm. */
    val needsSetup get() = !useLocal && isEmpty

    /** Origins (schema://host:poort) waarbinnen de WebView mag blijven en de brug werkt. */
    fun origins(): Set<String> = listOfNotNull(local, remote).mapNotNull(::originOf).toSet()

    data class Health(val ok: Boolean, val url: String, val version: String? = null, val error: String? = null) {
        fun toJson(): JSONObject = JSONObject().put("ok", ok).put("url", url).put("version", version).put("error", error)
    }

    /** Eerst thuis (kort), dan extern. Null als geen van beide antwoordt. */
    fun pick(): Pair<Health?, List<Health>> {
        val tried = mutableListOf<Health>()
        local?.let { url -> health(url, 1500, 2500).also(tried::add).takeIf { it.ok }?.let { return it to tried } }
        remote?.let { url -> health(url, 6000, 10000).also(tried::add).takeIf { it.ok }?.let { return it to tried } }
        return null to tried
    }

    companion object {
        const val DEFAULT_PORT = 8090

        /** "192.168.1.20" → "http://192.168.1.20:8090"; "filament.nl" → "https://filament.nl". Null als ongeldig. */
        fun normalize(raw: String?): String? {
            var s = raw?.trim()?.trimEnd('/') ?: return null
            if (s.isEmpty()) return null
            if (!s.contains("://")) {
                val host = s.substringBefore('/').substringBefore(':')
                val lan = isPrivateHost(host)
                s = (if (lan) "http://" else "https://") + s
                if (lan && !s.substringAfter("://").substringBefore('/').contains(':')) {
                    s = s.replaceFirst(host, "$host:$DEFAULT_PORT")
                }
            }
            return try {
                val u = URL(s)
                if (u.protocol != "http" && u.protocol != "https" || u.host.isNullOrEmpty()) null
                else originOf(s)
            } catch (e: Exception) {
                null
            }
        }

        fun originOf(url: String): String? = try {
            val u = URL(url)
            val port = if (u.port == -1 || u.port == u.defaultPort) "" else ":${u.port}"
            "${u.protocol}://${u.host.lowercase()}$port"
        } catch (e: Exception) {
            null
        }

        fun isPrivateHost(host: String): Boolean {
            val h = host.lowercase()
            if (h == "localhost" || h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".home") || !h.contains('.')) return true
            val p = h.split('.').mapNotNull { it.toIntOrNull() }
            if (p.size != 4) return false
            return p[0] == 10 || p[0] == 127 || (p[0] == 192 && p[1] == 168) || (p[0] == 172 && p[1] in 16..31) ||
                (p[0] == 100 && p[1] in 64..127)
        }

        /** GET <url>/healthz: antwoordt een Filament-wiel-server met {"status":"ok","version":…}? */
        fun health(url: String, connectMs: Int, readMs: Int): Health {
            val base = normalize(url) ?: return Health(false, url, error = "Ongeldig adres")
            var conn: HttpURLConnection? = null
            return try {
                conn = (URL("$base/healthz").openConnection() as HttpURLConnection).apply {
                    connectTimeout = connectMs
                    readTimeout = readMs
                    instanceFollowRedirects = false
                    setRequestProperty("Accept", "application/json")
                }
                val code = conn.responseCode
                if (code in 300..399) return Health(false, base, error = "Het adres stuurt door naar een andere pagina (inlogscherm van een proxy?)")
                if (code != 200) return Health(false, base, error = "De server antwoordt met fout $code")
                val body = conn.inputStream.bufferedReader().use { it.readText() }
                val json = try { JSONObject(body) } catch (e: Exception) { null }
                if (json?.optString("status") != "ok") return Health(false, base, error = "Dit is geen Filament-wiel-server")
                Health(true, base, version = json.optString("version").ifEmpty { null })
            } catch (e: java.net.SocketTimeoutException) {
                Health(false, base, error = "Geen antwoord (time-out)")
            } catch (e: java.net.UnknownHostException) {
                Health(false, base, error = "Adres onbekend (geen internet of typfout?)")
            } catch (e: javax.net.ssl.SSLException) {
                Health(false, base, error = "Beveiligde verbinding mislukt: ${e.message}")
            } catch (e: Exception) {
                Health(false, base, error = "Niet bereikbaar: ${e.message ?: e.javaClass.simpleName}")
            } finally {
                conn?.disconnect()
            }
        }

        /** Zoekt Filament-wiel-servers in het eigen wifi-netwerk (/24, poort 8090). Duurt een paar seconden. */
        fun discover(context: Context, port: Int = DEFAULT_PORT): List<Health> {
            val cm = context.getSystemService(ConnectivityManager::class.java) ?: return emptyList()
            val net = cm.activeNetwork ?: return emptyList()
            val caps = cm.getNetworkCapabilities(net)
            if (caps == null || !(caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))) {
                return emptyList()
            }
            val own = cm.getLinkProperties(net)?.linkAddresses
                ?.map { it.address }?.filterIsInstance<Inet4Address>()?.firstOrNull { it.isSiteLocalAddress }
                ?: return emptyList()
            val b = own.address
            val prefix = "${b[0].toInt() and 0xFF}.${b[1].toInt() and 0xFF}.${b[2].toInt() and 0xFF}."
            val pool = Executors.newFixedThreadPool(48)
            try {
                val jobs = (1..254).map { n ->
                    pool.submit(Callable { health("http://$prefix$n:$port", 400, 800) })
                }
                return jobs.mapNotNull { f ->
                    try { f.get(5, TimeUnit.SECONDS).takeIf { it.ok } } catch (e: Exception) { null }
                }
            } finally {
                pool.shutdownNow()
            }
        }
    }
}
