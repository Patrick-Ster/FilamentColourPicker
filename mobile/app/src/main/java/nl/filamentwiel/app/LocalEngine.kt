package nl.filamentwiel.app

import android.content.Context
import android.util.Base64
import android.webkit.CookieManager
import android.webkit.WebResourceResponse
import nl.filamentwiel.core.api.ApiRequest
import nl.filamentwiel.core.api.ApiResponse
import nl.filamentwiel.core.api.FileResponse
import nl.filamentwiel.core.api.Frontend
import nl.filamentwiel.core.api.LocalApi
import nl.filamentwiel.core.api.Settings
import nl.filamentwiel.core.sync.Replica
import nl.filamentwiel.core.sync.UrlTransport
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * De lokale modus: de API van de server (mobile/shared, [LocalApi]) draait in de app, met de database
 * in files/filaments.db en foto's en back-ups in files/photos en files/backups. De WebView laadt de
 * webapp van [ORIGIN]; [MainActivity] geeft verzoeken daarheen hier door.
 *
 * Alle aanroepen lopen over één achtergrondthread, want [LocalApi] is niet geschikt voor gelijktijdig gebruik.
 */
object LocalEngine {
    /** Vaste origin die Android zelf nooit opvraagt (zelfde idee als WebViewAssetLoader). */
    const val HOST = "appassets.androidplatform.net"
    const val ORIGIN = "https://$HOST"

    private val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "local-api").apply { isDaemon = true } }
    @Volatile private var api: LocalApi? = null
    @Volatile private var index: String? = null

    /**
     * Welke gegevens de WebView op [ORIGIN] ziet: false = "alleen op deze telefoon" (files/filaments.db),
     * true = de offline kopie van de server (files/copy/, zie [Replica]). Gezet door MainActivity.
     */
    @Volatile var copyMode = false

    @Volatile private var replica: Replica? = null

    /** Voert [block] uit op de API-thread en wacht op het resultaat. Niet op de UI-thread aanroepen. */
    fun <T> run(context: Context, block: (LocalApi) -> T): T {
        val app = context.applicationContext
        return onThread { block(if (copyMode) replica(app).api() else api(app)) }
    }

    /** Op de API-thread met de offline kopie, ongeacht [copyMode] (achtergrondsynchronisatie, widget). */
    fun <T> withCopy(context: Context, block: (Replica) -> T): T {
        val app = context.applicationContext
        return onThread { block(replica(app)) }
    }

    /** Wachtrij versturen en de kopie verversen vanaf de server op [origin] (met de inlogcookie van de WebView). */
    fun syncCopy(context: Context, origin: String): Replica.Report = withCopy(context) { r ->
        r.sync(UrlTransport(origin, cookie = {
            try { CookieManager.getInstance().getCookie(origin) } catch (e: Exception) { null }
        }))
    }

    private fun <T> onThread(block: () -> T): T {
        val f = executor.submit(Callable { block() })
        return try {
            f.get(5, TimeUnit.MINUTES) // terugzetten van een grote back-up mag even duren
        } catch (e: java.util.concurrent.ExecutionException) {
            throw e.cause ?: e
        }
    }

    /** Alleen aanroepen op de API-thread. */
    private fun replica(context: Context): Replica = replica ?: synchronized(this) {
        replica ?: run {
            val dir = File(context.filesDir, "copy")
            Replica(dir, { f -> AndroidSql.openFile(f) }, { db, outbox ->
                LocalApi(db, Settings(appVersion = BuildConfig.VERSION_NAME, dataDir = dir, user = "telefoon (offline)", mode = "copy"),
                    openFile = { AndroidSql.openPlain(it) }, photos = AndroidPhotos, outbox = outbox)
            }, AndroidSql.openFile(File(dir, "outbox.db"), migrate = false))
        }.also { replica = it }
    }

    /** Alleen aanroepen op de API-thread. */
    private fun api(context: Context): LocalApi = api ?: synchronized(this) {
        api ?: create(context).also { api = it }
    }

    private fun create(context: Context): LocalApi {
        val db = AndroidSql.open(context)
        val settings = Settings(
            appVersion = BuildConfig.VERSION_NAME,
            dataDir = context.filesDir,
            user = "deze telefoon",
            mode = "local",
        )
        return LocalApi(db, settings, openFile = { AndroidSql.openPlain(it) }, photos = AndroidPhotos)
    }

    /** Eén API-verzoek (pad met query). Bij een fout in de app zelf: 500 met de melding, zoals de server. */
    fun call(context: Context, method: String, url: String, contentType: String?, body: ByteArray?): ApiResponse = try {
        run(context) { it.handle(ApiRequest.of(method, url, body, contentType?.ifEmpty { null }, mapOf("host" to HOST))) }
    } catch (e: Exception) {
        ApiResponse(500, JSONObject().put("detail", "Fout in de app: ${e.message ?: e.javaClass.simpleName}").toString().toByteArray())
    }

    fun bytes(resp: ApiResponse): ByteArray = if (resp is FileResponse) resp.file.readBytes() else resp.body

    /** Kopteksten voor fetch() in de webapp. */
    fun headersJson(resp: ApiResponse): JSONObject {
        val h = JSONObject().put("content-type", resp.contentType)
        resp.headers.forEach { (k, v) -> h.put(k.lowercase(), v) }
        return h
    }

    fun base64(data: ByteArray): String = Base64.encodeToString(data, Base64.NO_WRAP)

    // ---------- pagina's en bestanden voor de WebView ----------

    /**
     * Antwoord op een GET van de WebView naar [ORIGIN]: de webapp uit de assets (web/static, uit
     * app/static bij het bouwen), de startpagina, of de API (foto's, labels, downloads).
     */
    fun intercept(context: Context, url: String): WebResourceResponse {
        val rest = url.removePrefix(ORIGIN)
        val path = rest.substringBefore('?').substringBefore('#').ifEmpty { "/" }
        return when {
            path.startsWith("/static/") -> asset(context, "web" + path)
            path == "/favicon.ico" -> asset(context, "web/static/icons/favicon.png")
            path == "/" || path.startsWith("/f/") -> html(200, index(context))
            path == "/sw.js" -> response(404, "text/plain", "Geen service worker in de app".toByteArray())
            else -> web(call(context, "GET", rest.substringBefore('#').ifEmpty { "/" }, null, null))
        }
    }

    private fun index(context: Context): String = index ?: run {
        val static = context.assets.list("web/static")?.toList() ?: emptyList()
        val modules = static.filter { it.endsWith(".js") }
        val page = context.assets.open("web/static/index.html").bufferedReader().use { it.readText() }
        val version = BuildConfig.VERSION_NAME
        Frontend.renderIndex(page, modules, version, null, Frontend.token(version, "app${BuildConfig.VERSION_CODE}"))
            .also { index = it }
    }

    private fun asset(context: Context, name: String): WebResourceResponse = try {
        val stream = context.assets.open(name.substringBefore('?'))
        response(200, mime(name), stream, mapOf("Cache-Control" to "no-cache"))
    } catch (e: java.io.IOException) {
        response(404, "text/plain", "Niet gevonden".toByteArray())
    }

    private fun web(resp: ApiResponse): WebResourceResponse {
        if (resp.status in 300..399) {
            // WebResourceResponse kan niet omleiden: een pagina die meteen doorgaat.
            val to = resp.headers.entries.firstOrNull { it.key.equals("location", true) }?.value ?: "/"
            val q = JSONObject.quote(to)
            return html(200, "<!DOCTYPE html><meta charset=utf-8><script>location.replace($q)</script>")
        }
        val stream: InputStream = if (resp is FileResponse) FileInputStream(resp.file) else ByteArrayInputStream(resp.body)
        return response(resp.status, resp.contentType, stream, resp.headers)
    }

    private fun html(status: Int, page: String) =
        response(status, "text/html; charset=utf-8", page.toByteArray(), mapOf("Cache-Control" to "no-cache"))

    private fun response(status: Int, contentType: String, body: ByteArray, headers: Map<String, String> = emptyMap()) =
        response(status, contentType, ByteArrayInputStream(body), headers)

    private fun response(status: Int, contentType: String, body: InputStream, headers: Map<String, String> = emptyMap()): WebResourceResponse {
        val mime = contentType.substringBefore(';').trim()
        val charset = contentType.substringAfter("charset=", "").trim().ifEmpty { null }
        val reason = REASONS[status] ?: if (status < 400) "OK" else "Error"
        val code = if (status in 300..399) 200 else status
        return WebResourceResponse(mime, charset, code, reason, headers + ("Access-Control-Allow-Origin" to ORIGIN), body)
    }

    private val REASONS = mapOf(200 to "OK", 201 to "Created", 204 to "No Content", 400 to "Bad Request", 404 to "Not Found",
        409 to "Conflict", 413 to "Payload Too Large", 422 to "Unprocessable Entity", 500 to "Internal Server Error")

    fun mime(name: String): String = when (name.substringBefore('?').substringAfterLast('.').lowercase()) {
        "js" -> "text/javascript; charset=utf-8"
        "css" -> "text/css; charset=utf-8"
        "html" -> "text/html; charset=utf-8"
        "svg" -> "image/svg+xml"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "webp" -> "image/webp"
        "woff2" -> "font/woff2"
        "json" -> "application/json"
        "webmanifest" -> "application/manifest+json"
        else -> "application/octet-stream"
    }
}
