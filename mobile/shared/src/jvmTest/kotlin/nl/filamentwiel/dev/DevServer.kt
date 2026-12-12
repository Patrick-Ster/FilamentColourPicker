package nl.filamentwiel.dev

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import nl.filamentwiel.core.Clock
import nl.filamentwiel.core.api.ApiRequest
import nl.filamentwiel.core.api.FileResponse
import nl.filamentwiel.core.api.Frontend
import nl.filamentwiel.core.api.JSON
import nl.filamentwiel.core.api.LocalApi
import nl.filamentwiel.core.api.Model
import nl.filamentwiel.core.api.PhotoError
import nl.filamentwiel.core.api.PhotoProcessor
import nl.filamentwiel.core.api.Settings
import nl.filamentwiel.core.db.JdbcSql
import nl.filamentwiel.core.db.Migrator
import nl.filamentwiel.core.model.Drying
import java.awt.RenderingHints
import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.InetSocketAddress
import java.util.concurrent.Executors
import javax.imageio.IIOImage
import javax.imageio.ImageIO
import javax.imageio.ImageWriteParam

/**
 * Testserver op de computer: de Kotlin-API (LocalApi) achter HTTP, met de webapp uit app/static.
 * Zo draaien de pytest-API-tests en de browsertests ook tegen de app-logica.
 *
 * Gebruik: DevServer <poort> <repo-map> [datamap]
 * POST /__reset {data_dir, low_stock, default_nozzle, dry_days, backup_keep, backup_dir} begint opnieuw.
 */
class DevServer(private val repo: File, dataDir: File) {
    private val static = File(repo, "app/static")
    private val lock = Any()
    private var db: JdbcSql? = null
    private lateinit var api: LocalApi
    private val version = Regex("__version__\\s*=\\s*\"([^\"]+)\"").find(File(repo, "app/__init__.py").readText())?.groupValues?.get(1) ?: "0"

    init { reset(mapOf("data_dir" to dataDir.path)) }

    private fun reset(cfg: Map<String, Any?>) = synchronized(lock) {
        db?.close()
        val dataDir = File(cfg["data_dir"] as String)
        dataDir.mkdirs(); File(dataDir, "photos").mkdirs()
        val d = JdbcSql.open(File(dataDir, "filaments.db").path)
        Migrator.migrate(d)
        db = d
        @Suppress("UNCHECKED_CAST")
        val dry = when (val v = cfg["dry_days"]) { is Map<*, *> -> v.mapKeys { it.key.toString() }.mapValues { (it.value as Number).toInt() }; is String -> Drying.parseDays(v); else -> Drying.DEFAULT_DAYS }
        val settings = Settings(appVersion = version, dataDir = dataDir, backupDir = (cfg["backup_dir"] as String?)?.let(::File),
            lowStock = (cfg["low_stock"] as Number?)?.toInt() ?: 150, defaultNozzle = cfg["default_nozzle"] as String? ?: "0.4",
            dryDays = dry, backupKeep = (cfg["backup_keep"] as Number?)?.toInt() ?: 14, mode = null)
        api = LocalApi(d, settings, Clock(), { JdbcSql.openPlain(it) }, JvmPhotos)
    }

    fun start(port: Int) {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", port), 64)
        server.executor = Executors.newCachedThreadPool()
        server.createContext("/") { ex -> try { serve(ex) } catch (e: Exception) { e.printStackTrace(); runCatching { send(ex, 500, "text/plain", e.toString().toByteArray()) } } finally { ex.close() } }
        server.start()
        println("Kotlin-testserver op http://127.0.0.1:$port")
    }

    private fun send(ex: HttpExchange, status: Int, type: String?, body: ByteArray, headers: Map<String, String> = emptyMap()) {
        type?.let { ex.responseHeaders.add("Content-Type", it) }
        headers.forEach { (k, v) -> ex.responseHeaders.add(k, v) }
        val noBody = status == 204 || status == 304 || ex.requestMethod == "HEAD"
        ex.sendResponseHeaders(status, if (noBody) -1 else if (body.isEmpty()) -1 else body.size.toLong())
        if (!noBody && body.isNotEmpty()) ex.responseBody.use { it.write(body) }
    }

    private fun modules() = static.listFiles { f -> f.name.endsWith(".js") }!!.map { it.name }

    private fun serve(ex: HttpExchange) {
        val uri = ex.requestURI.rawPath + (ex.requestURI.rawQuery?.let { "?$it" } ?: "")
        val path = ex.requestURI.path
        val method = ex.requestMethod
        when {
            path == "/__reset" && method == "POST" -> {
                @Suppress("UNCHECKED_CAST")
                reset(Model.plain(JSON.parseToJsonElement(ex.requestBody.readBytes().decodeToString())) as Map<String, Any?>)
                return send(ex, 200, "application/json", "{\"ok\": true}".toByteArray())
            }
            path == "/api/events" -> return events(ex)
            (path == "/" || path.startsWith("/f/")) && method == "GET" -> {
                val page = Frontend.renderIndex(File(static, "index.html").readText(), modules(), version, null, Frontend.token(version, "dev"))
                return send(ex, 200, "text/html; charset=utf-8", page.toByteArray(), mapOf("Cache-Control" to "no-cache"))
            }
            path == "/sw.js" -> {
                val fonts = File(static, "fonts").listFiles { f -> f.name.endsWith(".woff2") }?.map { it.name } ?: emptyList()
                val src = Frontend.renderSw(File(repo, "app/sw.js").readText(), modules(), fonts, Frontend.token(version, "dev"))
                return send(ex, 200, "text/javascript; charset=utf-8", src.toByteArray(), mapOf("Cache-Control" to "no-cache", "Service-Worker-Allowed" to "/"))
            }
            path == "/favicon.ico" -> return send(ex, 200, "image/png", File(static, "icons/favicon.png").readBytes())
            path.startsWith("/static/") -> {
                val f = File(static, path.removePrefix("/static/")).canonicalFile
                if (!f.path.startsWith(static.canonicalPath) || !f.isFile) return send(ex, 404, "application/json", "{\"detail\":\"Not Found\"}".toByteArray())
                return send(ex, 200, mime(f.name), f.readBytes(), mapOf("Cache-Control" to "no-cache"))
            }
        }
        val body = ex.requestBody.readBytes()
        val headers = ex.requestHeaders.entries.associate { it.key.lowercase() to it.value.first() }
        val req = ApiRequest.of(method, uri, body, ex.requestHeaders.getFirst("Content-Type"), headers)
        val resp = synchronized(lock) { api.handle(req) }
        if (resp is FileResponse) return send(ex, resp.status, resp.contentType, resp.file.readBytes(), resp.headers)
        send(ex, resp.status, if (resp.status == 204) null else resp.contentType, resp.body, resp.headers)
    }

    private fun events(ex: HttpExchange) {
        ex.responseHeaders.add("Content-Type", "text/event-stream")
        ex.responseHeaders.add("Cache-Control", "no-store")
        ex.sendResponseHeaders(200, 0)
        val out = ex.responseBody
        val queue = java.util.concurrent.LinkedBlockingQueue<String>()
        val unsubscribe = synchronized(lock) { api.hub.subscribe { queue.offer(it) } }
        try {
            out.write("retry: 3000\n\n".toByteArray()); out.flush()
            while (true) {
                val data = queue.poll(15, java.util.concurrent.TimeUnit.SECONDS)
                val text = if (data == null) ": ping\n\n" else {
                    val kind = (Model.plain(JSON.parseToJsonElement(data)) as Map<*, *>)["type"] ?: "scan"
                    "event: $kind\ndata: $data\n\n"
                }
                out.write(text.toByteArray()); out.flush()
            }
        } catch (e: Exception) {
        } finally { unsubscribe() }
    }

    private fun mime(name: String) = when (name.substringAfterLast('.')) {
        "js" -> "text/javascript; charset=utf-8"; "css" -> "text/css; charset=utf-8"; "svg" -> "image/svg+xml"
        "png" -> "image/png"; "woff2" -> "font/woff2"; "webmanifest" -> "application/manifest+json"; "html" -> "text/html; charset=utf-8"
        "json" -> "application/json"; else -> "application/octet-stream"
    }

    companion object {
        @JvmStatic fun main(args: Array<String>) {
            val port = args.getOrNull(0)?.toInt() ?: 8099
            val repo = File(args.getOrNull(1) ?: ".").absoluteFile
            val data = File(args.getOrNull(2) ?: File(System.getProperty("java.io.tmpdir"), "fw-dev").path)
            DevServer(repo, data).start(port)
        }
    }
}

/** Foto's op de JVM: zoals photos.process (verkleinen tot 1200 px, JPEG). EXIF-draaien niet, alleen voor tests. */
object JvmPhotos : PhotoProcessor {
    override fun process(data: ByteArray): ByteArray {
        val img = try { ImageIO.read(data.inputStream()) } catch (e: Exception) { null }
            ?: throw PhotoError("Onbekend of beschadigd afbeeldingsbestand (gebruik JPEG, PNG of WebP)")
        val scale = minOf(1.0, 1200.0 / maxOf(img.width, img.height))
        val w = maxOf(1, (img.width * scale).toInt()); val h = maxOf(1, (img.height * scale).toInt())
        val out = BufferedImage(w, h, BufferedImage.TYPE_INT_RGB)
        out.createGraphics().apply {
            setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC)
            color = java.awt.Color.WHITE; fillRect(0, 0, w, h)
            drawImage(img, 0, 0, w, h, null); dispose()
        }
        val buf = ByteArrayOutputStream()
        val writer = ImageIO.getImageWritersByFormatName("jpeg").next()
        writer.output = ImageIO.createImageOutputStream(buf)
        writer.write(null, IIOImage(out, null, null), writer.defaultWriteParam.apply { compressionMode = ImageWriteParam.MODE_EXPLICIT; compressionQuality = 0.85f })
        writer.dispose()
        return buf.toByteArray()
    }
}
