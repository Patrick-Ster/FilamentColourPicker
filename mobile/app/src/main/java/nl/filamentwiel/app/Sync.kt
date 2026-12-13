package nl.filamentwiel.app

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.webkit.CookieManager
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Haalt GET /api/today op de achtergrond op (van de server, of in de lokale modus van [LocalEngine]) en werkt daarmee de widget en de meldingen bij.
 * Draait elke 15 minuten (het minimum van JobScheduler), bij het openen of sluiten van de app,
 * als de widget wordt toegevoegd, en één keer rond de geschatte eindtijd van een print.
 */
object Sync {
    private const val PREFS = "sync"

    sealed class Result {
        data class Ok(val origin: String, val json: JSONObject) : Result()
        data class Failed(val error: String) : Result()
    }

    private val lock = Any()

    fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun snapshot(context: Context): Today.Snapshot? = Today.fromJson(prefs(context).getString("snapshot", null))
    fun error(context: Context): String? = prefs(context).getString("error", null)
    fun origin(context: Context): String? = prefs(context).getString("origin", null)

    /** Eén ronde: ophalen, verschil bepalen, melden, widget bijwerken. Blokkeert; niet op de UI-thread aanroepen. */
    fun run(context: Context) = synchronized(lock) {
        val config = ServerConfig(context)
        if (config.needsSetup) {
            FilamentWidget.refresh(context)
            return@synchronized
        }
        val now = System.currentTimeMillis()
        val result = when {
            config.useLocal -> fetchLocal(context)
            else -> fetch(config).let { r ->
                // Met verbinding ook de offline kopie bijwerken; zonder verbinding de widget uit de kopie vullen.
                if (r is Result.Ok && config.offlineCopy) try { LocalEngine.syncCopy(context, r.origin) } catch (e: Exception) { /* volgende ronde */ }
                if (r is Result.Failed && config.offlineCopy) fetchCopy(context, config.last ?: LocalEngine.ORIGIN) ?: r else r
            }
        }
        when (val r = result) {
            is Result.Ok -> {
                val prev = snapshot(context)
                val cur = Today.parse(r.json, now)
                val events = Today.diff(prev, cur, now)
                val next = Today.carry(prev, cur, events)
                prefs(context).edit()
                    .putString("snapshot", Today.toJson(next))
                    .putString("origin", r.origin)
                    .remove("error")
                    .apply()
                Notifier.apply(context, events, next, r.origin)
                // Rond de geschatte eindtijd nog een keer kijken, zodat "zou klaar moeten zijn" op tijd komt.
                next.job?.remainingMs(now)?.takeIf { it > 0 && next.doneJob != next.job.id }?.let {
                    SyncJob.once(context, SyncJob.ID_PRINT_END, it + 30_000)
                }
            }
            is Result.Failed -> prefs(context).edit().putString("error", r.error).apply()
        }
        // Back-ups ook naar de gekozen map (Instellingen → Back-up naar map), als die er is.
        if (config.useLocal) BackupFolder.sync(context)
        FilamentWidget.refresh(context)
    }

    fun runAsync(context: Context) {
        val app = context.applicationContext
        thread(name = "sync") { try { run(app) } catch (e: Exception) { /* volgende ronde opnieuw */ } }
    }

    // ---------- lokaal ----------

    /** Lokale modus: eerst de dagelijkse automatische back-up (als die aan de beurt is), dan /api/today. */
    fun fetchLocal(context: Context): Result = try {
        val resp = LocalEngine.run(context) { api ->
            val keep = api.pref().backupKeep
            if (keep > 0 && api.backup.due()) api.backup.runAuto(keep)
            api.handle(nl.filamentwiel.core.api.ApiRequest.of("GET", "/api/today"))
        }
        if (resp.status in 200..299) Result.Ok(LocalEngine.ORIGIN, JSONObject(String(resp.body)))
        else Result.Failed("Fout ${resp.status} in de app")
    } catch (e: Exception) {
        Result.Failed("Lokale gegevens: ${e.message ?: e.javaClass.simpleName}")
    }

    /** Offline kopie van de server (als die er is): /api/today voor widget en meldingen. */
    fun fetchCopy(context: Context, origin: String): Result? = try {
        val resp = LocalEngine.withCopy(context) { r ->
            if (!r.ready) null else r.api().handle(nl.filamentwiel.core.api.ApiRequest.of("GET", "/api/today"))
        }
        if (resp != null && resp.status in 200..299) Result.Ok(origin, JSONObject(String(resp.body))) else null
    } catch (e: Exception) {
        null
    }

    /** Lokale modus: nu een back-up maken (knop in de melding). */
    fun backupLocal(context: Context): Result = try {
        val resp = LocalEngine.run(context) { it.handle(nl.filamentwiel.core.api.ApiRequest.of("POST", "/api/backups")) }
        val body = String(resp.body)
        if (resp.status in 200..299) Result.Ok(LocalEngine.ORIGIN, if (body.isBlank()) JSONObject() else JSONObject(body))
        else Result.Failed(try { JSONObject(body).optString("detail") } catch (e: Exception) { "" }.ifEmpty { "Fout ${resp.status}" })
    } catch (e: Exception) {
        Result.Failed(e.message ?: e.javaClass.simpleName)
    }

    // ---------- HTTP ----------

    fun fetch(config: ServerConfig): Result {
        // Eerst het adres dat de vorige keer werkte (meestal goed), anders opnieuw kiezen zoals de app doet.
        val first = config.last?.takeIf { it in config.origins() }
        if (first != null) {
            val r = get(first, "/api/today")
            if (r is Result.Ok) return r
        }
        val (ok, tried) = config.pick()
        if (ok == null) return Result.Failed(tried.firstOrNull()?.error?.let { "Server niet bereikbaar: $it" } ?: "Server niet bereikbaar")
        config.last = ok.url
        return get(ok.url, "/api/today")
    }

    fun get(origin: String, path: String): Result = request(origin, path, "GET")

    fun post(origin: String, path: String): Result = request(origin, path, "POST")

    private fun request(origin: String, path: String, method: String): Result {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(origin + path).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                connectTimeout = 6000
                readTimeout = if (method == "POST") 60000 else 15000
                instanceFollowRedirects = false
                setRequestProperty("Accept", "application/json")
                setRequestProperty("User-Agent", "FilamentWielApp/${BuildConfig.VERSION_NAME}")
                cookies(origin)?.let { setRequestProperty("Cookie", it) }
                if (method == "POST") { doOutput = true; setFixedLengthStreamingMode(0) }
            }
            val code = conn.responseCode
            when {
                code == 401 || code in 300..399 -> Result.Failed("Inloggen nodig: open de app")
                code !in 200..299 -> Result.Failed(errorText(conn) ?: "Server antwoordt met fout $code")
                else -> {
                    val body = conn.inputStream.bufferedReader().use { it.readText() }
                    Result.Ok(origin, if (body.isBlank()) JSONObject() else JSONObject(body))
                }
            }
        } catch (e: org.json.JSONException) {
            Result.Failed("Onverwacht antwoord van de server")
        } catch (e: java.net.SocketTimeoutException) {
            Result.Failed("Geen antwoord van de server (time-out)")
        } catch (e: Exception) {
            Result.Failed("Niet bereikbaar: ${e.message ?: e.javaClass.simpleName}")
        } finally {
            conn?.disconnect()
        }
    }

    private fun errorText(conn: HttpURLConnection): String? = try {
        val body = conn.errorStream?.bufferedReader()?.use { it.readText() } ?: ""
        JSONObject(body).optString("detail").ifEmpty { null }
    } catch (e: Exception) {
        null
    }

    /** Dezelfde sessiecookie als de WebView (login voor het externe adres, ook Cloudflare Access). */
    private fun cookies(origin: String): String? = try {
        CookieManager.getInstance().getCookie(origin)?.takeIf { it.isNotBlank() }
    } catch (e: Exception) {
        null // WebView niet beschikbaar (bijv. tijdens een update van WebView zelf)
    }
}

/** JobScheduler-taak rond [Sync.run]. */
class SyncJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        thread(name = "sync-job") {
            try { Sync.run(applicationContext) } catch (e: Exception) { /* volgende ronde opnieuw */ }
            jobFinished(params, false)
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean = true

    companion object {
        const val ID_PERIODIC = 1
        const val ID_NOW = 2
        const val ID_PRINT_END = 3

        private fun component(context: Context) = ComponentName(context, SyncJob::class.java)

        /** Elke 15 minuten, ook na een herstart van de telefoon. Vervangt een bestaande planning niet. */
        fun schedule(context: Context) {
            val js = context.getSystemService(JobScheduler::class.java) ?: return
            if (js.getPendingJob(ID_PERIODIC) != null) return
            js.schedule(
                JobInfo.Builder(ID_PERIODIC, component(context))
                    .setPeriodic(15 * 60_000L)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPersisted(true)
                    .build()
            )
        }

        /** Eén keer, na [delayMs] (met netwerk). */
        fun once(context: Context, id: Int = ID_NOW, delayMs: Long = 0) {
            val js = context.getSystemService(JobScheduler::class.java) ?: return
            js.schedule(
                JobInfo.Builder(id, component(context))
                    .setMinimumLatency(delayMs)
                    .setOverrideDeadline(delayMs + 5 * 60_000L)
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .build()
            )
        }
    }
}
