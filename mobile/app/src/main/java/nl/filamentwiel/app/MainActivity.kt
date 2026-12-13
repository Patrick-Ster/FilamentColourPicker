package nl.filamentwiel.app

import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.app.AlertDialog
import android.os.Environment
import android.print.PrintAttributes
import android.print.PrintManager
import android.provider.MediaStore
import android.provider.Settings
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import android.window.OnBackInvokedDispatcher
import androidx.core.content.FileProvider
import nl.filamentwiel.core.sync.SyncClient
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import kotlin.concurrent.thread

/**
 * Eén scherm: een WebView met de webapp. Standaard draait die op de telefoon zelf ([LocalEngine],
 * origin https://appassets.androidplatform.net); wie dat kiest, verbindt met een eigen server.
 * Het verbindscherm (assets/setup) draait in dezelfde WebView. Wat een WebView zelf niet kan, doet
 * deze activity: NFC (via app/static/android.js), afdrukken, foto's kiezen of maken, downloads en de terugknop.
 */
class MainActivity : Activity() {
    private lateinit var root: FrameLayout
    private lateinit var web: WebView
    private lateinit var config: ServerConfig
    private lateinit var nfc: NfcReader

    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var cameraUri: Uri? = null
    private var dark = false

    /** Origin van de pagina die nu open is; de bruggen werken alleen voor de eigen server of het verbindscherm. */
    @Volatile private var pageUrl: String = ""

    private val setupUrl = "file:///android_asset/setup/index.html"

    /** Afmelden van live-gebeurtenissen van de lokale API (scans, printopdrachten). */
    private var unsubscribeLocal: (() -> Unit)? = null

    /** Download uit de lokale modus die wacht op een plek om op te slaan (opslaan-dialoog van Android). */
    private var pendingSave: String? = null

    /** Pad dat na het verbinden geopend moet worden (snelkoppeling, widget of melding), bijv. "/?open=scan". */
    private var pendingOpen: String? = null

    /** Server niet bereikbaar: de webapp draait op de offline kopie ([LocalEngine.copyMode]). */
    private var offline = false

    /** Gegevens uit de app zelf: alleen-op-de-telefoon, of de offline kopie van de server. */
    private val localActive get() = config.useLocal || offline

    private val handler = Handler(Looper.getMainLooper())
    private val retry = Runnable { tryReconnect(manual = false) }
    private var reconnecting = false
    private var lastCopySync = 0L

    /** Gedeeld G-code/3MF-bestand (adres, naam) dat de webapp nog moet openen. */
    private var pendingShared: Pair<String, String>? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        config = ServerConfig(this)
        dark = resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK ==
            android.content.res.Configuration.UI_MODE_NIGHT_YES

        web = WebView(this)
        root = FrameLayout(this).apply { addView(web, FrameLayout.LayoutParams(-1, -1)) }
        setContentView(root)
        edgeToEdge()

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            javaScriptCanOpenWindowsAutomatically = true
            setSupportMultipleWindows(false) // target=_blank en window.open openen in dezelfde WebView
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            mediaPlaybackRequiresUserGesture = true
            userAgentString = "$userAgentString FilamentWielApp/${BuildConfig.VERSION_NAME}"
        }
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false)

        web.addJavascriptInterface(AppBridge(), "FilamentAndroid")
        web.addJavascriptInterface(SetupBridge(), "FilamentSetup")
        web.addJavascriptInterface(LocalBridge(), "FilamentLocal")
        web.webViewClient = Client()
        web.webChromeClient = Chrome()
        web.setDownloadListener { url, userAgent, disposition, mime, _ -> download(url, userAgent, disposition, mime) }

        nfc = NfcReader(this,
            onTag = { tag -> runOnUiThread { js("window.__filamentNfcTag && window.__filamentNfcTag($tag)", serverOnly = true) } },
            onWritten = { id, err -> runOnUiThread { js("window.__filamentNfcWritten && window.__filamentNfcWritten($id, ${JSONObject.quote(err ?: "")} || null)", serverOnly = true) } },
        )

        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { goBack() }
        }

        Notifier.channels(this)
        SyncJob.schedule(this)

        pendingOpen = targetOf(intent)
        receiveShared(intent)
        if (savedInstanceState != null && pendingOpen == null && web.restoreState(savedInstanceState) != null) {
            if (savedInstanceState.getBoolean("offline") && !config.useLocal) { offline = true; LocalEngine.copyMode = true }
            if (localActive) subscribeLocal()
            return
        }
        start()
    }

    /** Lokaal openen, of verbinden met de server, of eerst het verbindscherm. */
    private fun start() {
        when {
            config.useLocal -> openLocal()
            config.isEmpty -> showSetup()
            else -> connect()
        }
    }

    // ---------- gedeelde bestanden (G-code/3MF) ----------

    /** Bestand gedeeld of geopend met de app: in de cache zetten en aan de webapp geven. */
    private fun receiveShared(intent: Intent?): Boolean {
        if (intent == null) return false
        val uri: Uri = when (intent.action) {
            Intent.ACTION_SEND -> (if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                else @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_STREAM))
            Intent.ACTION_VIEW -> intent.data?.takeIf { it.scheme == "content" }
            else -> null
        } ?: return false
        val name = displayName(uri) ?: uri.lastPathSegment ?: "print.gcode"
        val app = applicationContext
        thread(name = "shared-file") {
            val result = try {
                val input = contentResolver.openInputStream(uri) ?: throw java.io.IOException("niet te openen")
                Result.success(SharedFiles.store(app.cacheDir, input))
            } catch (e: Exception) { Result.failure(e) }
            runOnUiThread {
                result.onSuccess { token -> deliverShared("${LocalEngine.ORIGIN}/__shared/$token", name) }
                result.onFailure { e -> android.widget.Toast.makeText(this, tr("Bestand niet te lezen: ${e.message}", "Cannot read the file: ${e.message}"), android.widget.Toast.LENGTH_LONG).show() }
            }
        }
        return true
    }

    private fun displayName(uri: Uri): String? = try {
        contentResolver.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        }
    } catch (e: Exception) { null }

    private fun deliverShared(url: String, name: String) {
        if (isServerPage() && web.progress == 100) {
            js("window.__sharedPrint && window.__sharedPrint(${JSONObject.quote(url)}, ${JSONObject.quote(name)})", serverOnly = true)
        } else {
            pendingShared = url to name
            if (!isServerPage() && !config.needsSetup && !isSetupPage()) start()
        }
    }

    /** Snelkoppeling, widget of melding terwijl de app al open is (singleTask). */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (receiveShared(intent)) return
        val target = targetOf(intent) ?: return
        val origin = ServerConfig.originOf(pageUrl)
        if (origin != null && isServerPage()) {
            web.loadUrl(origin + target)
        } else {
            pendingOpen = target
            // Op het formulier van het verbindscherm blijft het doel bewaard tot er verbonden is.
            if (!config.needsSetup && !(isSetupPage() && pageUrl.contains("mode=form"))) start()
        }
    }

    // ---------- verbinden ----------

    private fun showSetup(mode: String = "form", error: String? = null) {
        val q = StringBuilder("?mode=").append(Uri.encode(mode))
        if (error != null) q.append("&error=").append(Uri.encode(Lang.server(this, error)))
        web.loadUrl(setupUrl + q)
    }

    /** De webapp op de telefoon zelf. */
    private fun openLocal() {
        leaveCopy()
        subscribeLocal()
        web.clearHistory()
        web.loadUrl(LocalEngine.ORIGIN + (pendingOpen ?: "/"))
        pendingOpen = null
        askNotifications()
    }

    /** Live-gebeurtenissen van de lokale API naar de webapp (vervangt EventSource("/api/events")). */
    private fun subscribeLocal() {
        if (unsubscribeLocal != null) return
        thread(name = "local-events") {
            try {
                val off = LocalEngine.run(this) { api ->
                    api.hub.subscribe { data ->
                        val type = try { JSONObject(data).optString("type").ifEmpty { "scan" } } catch (e: Exception) { "scan" }
                        runOnUiThread {
                            js("window.__localEvent && window.__localEvent(${JSONObject.quote(type)}, ${JSONObject.quote(data)})", localOnly = true)
                        }
                    }
                }
                runOnUiThread { if (unsubscribeLocal == null && !isDestroyed) unsubscribeLocal = off else off() }
            } catch (e: Exception) {
                runOnUiThread { toast(tr("Lokale gegevens openen mislukt: ${e.message}", "Opening local data failed: ${e.message}")) }
            }
        }
    }

    private fun connect() {
        showSetup("connecting")
        thread(name = "connect") {
            val (ok, tried) = config.pick()
            runOnUiThread {
                if (ok != null) {
                    config.last = ok.url
                    web.clearHistory()
                    web.loadUrl(ok.url + (pendingOpen ?: "/"))
                    pendingOpen = null
                    askNotifications()
                } else {
                    val why = tried.joinToString("\n") { "${it.url}: ${it.error}" }.ifEmpty { "Geen adres ingesteld" }
                    goOffline(why)
                }
            }
        }
    }

    // ---------- offline kopie van de server ----------

    /** Server onbereikbaar: verder op de offline kopie als die er is, anders het verbindscherm. */
    private fun goOffline(why: String) {
        if (config.useLocal || !config.offlineCopy) { showSetup("offline", why); return }
        thread(name = "copy-check") {
            val ready = try { LocalEngine.withCopy(this) { it.ready } } catch (e: Exception) { false }
            runOnUiThread { if (ready) openCopy() else showSetup("offline", why) }
        }
    }

    private fun openCopy() {
        val path = pendingOpen ?: serverPath(pageUrl) ?: "/"
        pendingOpen = null
        offline = true
        LocalEngine.copyMode = true
        unsubscribeLocal?.invoke(); unsubscribeLocal = null
        subscribeLocal()
        web.clearHistory()
        web.loadUrl(LocalEngine.ORIGIN + path)
        toast(tr("Server niet bereikbaar: je werkt in de kopie op deze telefoon", "Server not reachable: you are working in the copy on this phone"))
        scheduleRetry(RETRY_MS)
    }

    private fun leaveCopy() {
        handler.removeCallbacks(retry)
        if (!offline && !LocalEngine.copyMode) return
        offline = false
        LocalEngine.copyMode = false
        unsubscribeLocal?.invoke(); unsubscribeLocal = null
    }

    private fun scheduleRetry(ms: Long) {
        handler.removeCallbacks(retry)
        if (offline) handler.postDelayed(retry, ms)
    }

    /** Server weer bereikbaar? Dan eerst de offline wijzigingen versturen, daarna terug naar de server. */
    private fun tryReconnect(manual: Boolean) {
        if (!offline || reconnecting) return
        reconnecting = true
        thread(name = "reconnect") {
            val (ok, _) = config.pick()
            val report = ok?.let { try { LocalEngine.syncCopy(this, it.url) } catch (e: Exception) { null } }
            runOnUiThread {
                reconnecting = false
                if (!offline || isDestroyed) return@runOnUiThread
                val stillOffline = ok == null || report == null || report.stop == SyncClient.Stop.OFFLINE || report.stop == SyncClient.Stop.SERVER
                if (stillOffline) {
                    if (manual) toast(tr("De server is nog niet bereikbaar", "The server is not reachable yet"))
                    scheduleRetry(RETRY_MS)
                    return@runOnUiThread
                }
                val path = copyPath(pageUrl)
                leaveCopy()
                config.last = ok!!.url
                web.clearHistory()
                web.loadUrl(ok.url + path)
                if (report!!.sent > 0) toast(tr("Weer verbonden: ${report.sent} wijziging(en) naar de server gestuurd",
                    "Connected again: ${report.sent} change(s) sent to the server"))
                else if (report.stop == SyncClient.Stop.LOGIN && report.pending > 0) toast(tr("Log in; daarna gaan de offline wijzigingen naar de server",
                    "Log in; the offline changes are sent to the server afterwards"))
                showProblems()
            }
        }
    }

    /** Met verbinding: de kopie op de achtergrond bijwerken (hoogstens elke paar minuten). */
    private fun refreshCopy(origin: String) {
        if (config.useLocal || !config.offlineCopy || offline) return
        val now = System.currentTimeMillis()
        if (now - lastCopySync < COPY_EVERY_MS) return
        lastCopySync = now
        thread(name = "copy-sync") {
            try { LocalEngine.syncCopy(this, origin) } catch (e: Exception) { /* later opnieuw */ }
            runOnUiThread { if (!isDestroyed) showProblems() }
        }
    }

    /** Wat niet naar de server kon (bv. filament intussen verwijderd, nummer al bezet): één keer tonen. */
    private fun showProblems() {
        if (config.useLocal) return
        thread(name = "copy-problems") {
            val list = try {
                LocalEngine.withCopy(this) { r -> r.outbox.problems().map { it["text"].toString() }.also { if (it.isNotEmpty()) r.outbox.clearProblems() } }
            } catch (e: Exception) { emptyList() }
            if (list.isEmpty()) return@thread
            runOnUiThread {
                if (isDestroyed) return@runOnUiThread
                AlertDialog.Builder(this)
                    .setTitle(tr("Synchroniseren met de server", "Syncing with the server"))
                    .setMessage(list.joinToString("\n\n"))
                    .setPositiveButton("OK", null)
                    .show()
            }
        }
    }

    /** "/f/F012?x" van een serverpagina, of null. */
    private fun serverPath(url: String): String? {
        val origin = ServerConfig.originOf(url) ?: return null
        if (origin !in config.origins()) return null
        return url.removePrefix(origin).ifEmpty { "/" }.takeIf { it.startsWith("/") && !it.startsWith("/login") }
    }

    private fun copyPath(url: String): String =
        if (ServerConfig.originOf(url) == LocalEngine.ORIGIN) url.removePrefix(LocalEngine.ORIGIN).ifEmpty { "/" } else "/"

    /** Pagina van de webapp: lokaal of van de eigen server. Alleen daar werken de bruggen. */
    private fun isServerPage(url: String = pageUrl): Boolean = isLocalPage(url) ||
        (!localActive && ServerConfig.originOf(url)?.let { it in config.origins() } == true)
    private fun isLocalPage(url: String = pageUrl): Boolean = localActive && ServerConfig.originOf(url) == LocalEngine.ORIGIN
    private fun isSetupPage(url: String = pageUrl): Boolean = url.startsWith(setupUrl)

    private fun js(code: String, serverOnly: Boolean = false, setupOnly: Boolean = false, localOnly: Boolean = false) {
        if (serverOnly && !isServerPage()) return
        if (localOnly && !isLocalPage()) return
        if (setupOnly && !isSetupPage()) return
        web.evaluateJavascript(code, null)
    }

    // ---------- systeembalken ----------

    private fun edgeToEdge() {
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
        }
        root.setOnApplyWindowInsetsListener { v, insets ->
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                val ime = insets.getInsets(WindowInsets.Type.ime())
                v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            } else {
                @Suppress("DEPRECATION")
                v.setPadding(insets.systemWindowInsetLeft, insets.systemWindowInsetTop, insets.systemWindowInsetRight, insets.systemWindowInsetBottom)
            }
            insets
        }
        applyTheme(dark)
    }

    /** Kleur achter de systeembalken en lichte/donkere iconen, gelijk aan het thema van de webapp. */
    private fun applyTheme(isDark: Boolean) {
        dark = isDark
        root.setBackgroundColor(if (isDark) 0xFF0E0E10.toInt() else 0xFFF3F2EE.toInt())
        web.setBackgroundColor(if (isDark) 0xFF0E0E10.toInt() else 0xFFF3F2EE.toInt())
        if (Build.VERSION.SDK_INT >= 30) {
            val mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            window.insetsController?.setSystemBarsAppearance(if (isDark) 0 else mask, mask)
        } else {
            @Suppress("DEPRECATION")
            var flags = window.decorView.systemUiVisibility
            @Suppress("DEPRECATION")
            val light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
            flags = if (isDark) flags and light.inv() else flags or light
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = flags
        }
    }

    // ---------- levenscyclus ----------

    override fun onResume() {
        super.onResume()
        web.onResume()
        nfc.enable()
        if (offline) scheduleRetry(1500)
    }

    override fun onPause() {
        handler.removeCallbacks(retry)
        nfc.disable()
        web.onPause()
        CookieManager.getInstance().flush()
        if (!config.needsSetup) Sync.runAsync(this) // widget en meldingen bijwerken met wat er net in de app veranderd is
        super.onPause()
    }

    // ---------- meldingen ----------

    /** Android 13+: één keer om toestemming voor meldingen vragen, na de eerste geslaagde verbinding. */
    private fun askNotifications() {
        if (Build.VERSION.SDK_INT < 33 || Notifier.canPost(this)) return
        val prefs = getSharedPreferences("app", MODE_PRIVATE)
        if (prefs.getBoolean("askedNotifications", false)) return
        prefs.edit().putBoolean("askedNotifications", true).apply()
        requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), REQ_NOTIFY)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_NOTIFY && grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) Sync.runAsync(this)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
        outState.putBoolean("offline", offline)
    }

    override fun onDestroy() {
        handler.removeCallbacks(retry)
        unsubscribeLocal?.invoke()
        unsubscribeLocal = null
        web.destroy()
        super.onDestroy()
    }

    // ---------- terug ----------

    @Deprecated("Alleen voor Android 12 en ouder; nieuwer gaat via OnBackInvokedDispatcher")
    override fun onBackPressed() = goBack()

    /** Eerst een open dialoog of menu van de webapp sluiten, dan een pagina terug, dan de app uit. */
    private fun goBack() {
        if (!isServerPage()) {
            if (isSetupPage() && !config.needsSetup && web.canGoBack()) web.goBack() else finish()
            return
        }
        web.evaluateJavascript(
            "(function(){var d=document.querySelectorAll('dialog[open]');if(d.length){d[d.length-1].close();return 1}return 0})()"
        ) { closed ->
            if (closed == "1") return@evaluateJavascript
            if (web.canGoBack()) web.goBack() else finish()
        }
    }

    // ---------- WebView ----------

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url
            val url = uri.toString()
            return when (uri.scheme) {
                "http", "https" -> {
                    if (isServerPage(url) || (localActive && uri.host == LocalEngine.HOST)) false
                    else { openExternal(Intent(Intent.ACTION_VIEW, uri)); true }
                }
                "file" -> !url.startsWith(setupUrl)
                "intent" -> {
                    try { openExternal(Intent.parseUri(url, Intent.URI_INTENT_SCHEME).addCategory(Intent.CATEGORY_BROWSABLE)) } catch (e: Exception) { toast(tr("Deze link kan niet worden geopend", "This link cannot be opened")) }
                    true
                }
                else -> { openExternal(Intent(Intent.ACTION_VIEW, uri)); true } // slicer://, mailto:, tel: …
            }
        }

        /** De lokale modus: alles op [LocalEngine.ORIGIN] komt uit de app (POST e.d. gaan via [LocalBridge]). */
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            if (request.url.host != LocalEngine.HOST || request.url.scheme != "https") return null
            // Gedeeld bestand: ook voor een pagina van de eigen server (daarom CORS).
            if (request.url.path?.startsWith("/__shared/") == true) {
                val file = SharedFiles.open(cacheDir, request.url.lastPathSegment.orEmpty())
                    ?: return WebResourceResponse("text/plain", "utf-8", 404, "Not Found", mapOf("Access-Control-Allow-Origin" to "*"), "".byteInputStream())
                return WebResourceResponse("application/octet-stream", null, 200, "OK",
                    mapOf("Access-Control-Allow-Origin" to "*", "Cache-Control" to "no-store"), file.inputStream())
            }
            if (!localActive) return WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), "".byteInputStream())
            return LocalEngine.intercept(this@MainActivity, request.url.toString())
        }

        override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
            pageUrl = url
        }

        override fun onPageFinished(view: WebView, url: String) {
            if (!isLocalPage(url) && isServerPage(url)) ServerConfig.originOf(url)?.let { refreshCopy(it) }
            val shared = pendingShared ?: return
            if (!isServerPage(url)) return
            pendingShared = null
            js("window.__sharedPrint && window.__sharedPrint(${JSONObject.quote(shared.first)}, ${JSONObject.quote(shared.second)})", serverOnly = true)
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame || isLocalPage(request.url.toString()) || !isServerPage(request.url.toString())) return
            goOffline("${ServerConfig.originOf(request.url.toString())}: ${error.description}")
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            fileCallback?.onReceiveValue(null)
            fileCallback = callback
            val accept = params.acceptTypes.filter { it.isNotBlank() }
            val images = accept.isNotEmpty() && accept.all { it.startsWith("image/") }
            val camera = if (images) cameraIntent() else null
            val intent = if (params.isCaptureEnabled && camera != null) {
                camera
            } else {
                val pick = params.createIntent().addCategory(Intent.CATEGORY_OPENABLE)
                if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                Intent.createChooser(pick, params.title ?: tr("Bestand kiezen", "Choose file")).apply {
                    if (camera != null) putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(camera))
                }
            }
            return try {
                startActivityForResult(intent, REQ_FILE)
                true
            } catch (e: ActivityNotFoundException) {
                fileCallback = null
                toast(tr("Geen app gevonden om een bestand te kiezen", "No app found to choose a file"))
                false
            }
        }

        override fun onPermissionRequest(request: PermissionRequest) = request.deny() // camera/microfoon: niet gebruikt
    }

    private fun cameraIntent(): Intent? {
        val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE)
        if (intent.resolveActivity(packageManager) == null) return null
        val dir = File(cacheDir, "camera").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() } // vorige foto's: al geüpload of afgebroken
        val file = File(dir, "foto-${System.currentTimeMillis()}.jpg")
        val uri = FileProvider.getUriForFile(this, "$packageName.files", file)
        cameraUri = uri
        return intent.putExtra(MediaStore.EXTRA_OUTPUT, uri)
            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }

    @Deprecated("startActivityForResult is genoeg: de app heeft geen androidx.activity")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_SAVE) { saveLocal(resultCode, data?.data); return }
        if (requestCode == REQ_FOLDER) { folderChosen(resultCode, data?.data); return }
        if (requestCode != REQ_FILE) return
        val cb = fileCallback ?: return
        fileCallback = null
        if (resultCode != RESULT_OK) { cb.onReceiveValue(null); return }
        val picked = mutableListOf<Uri>()
        data?.clipData?.let { clip -> for (i in 0 until clip.itemCount) picked += clip.getItemAt(i).uri }
        data?.data?.let { if (it !in picked) picked += it }
        if (picked.isEmpty()) cameraUri?.let { picked += it } // foto gemaakt: staat in het EXTRA_OUTPUT-bestand
        cb.onReceiveValue(if (picked.isEmpty()) null else picked.toTypedArray())
    }

    private fun download(url: String, userAgent: String, disposition: String?, mime: String?) {
        if (url.startsWith(LocalEngine.ORIGIN + "/")) { downloadLocal(url, disposition, mime); return }
        if (!url.startsWith("http")) { toast(tr("Dit bestand kan de app niet downloaden", "The app cannot download this file")); return }
        val name = URLUtil.guessFileName(url, disposition, mime)
        try {
            val req = DownloadManager.Request(Uri.parse(url))
                .addRequestHeader("Cookie", CookieManager.getInstance().getCookie(url) ?: "")
                .addRequestHeader("User-Agent", userAgent)
                .setMimeType(mime)
                .setTitle(name)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            if (Build.VERSION.SDK_INT >= 29) req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
            else req.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, name)
            getSystemService(DownloadManager::class.java)?.enqueue(req) ?: throw IllegalStateException("geen downloadbeheer")
            toast(tr("Downloaden: $name", "Downloading: $name"))
        } catch (e: Exception) {
            toast(tr("Downloaden mislukt: ${e.message}", "Download failed: ${e.message}"))
        }
    }

    /** Lokaal bestand (export, back-up, slicerprofielen): Android vraagt waar het moet komen. */
    private fun downloadLocal(url: String, disposition: String?, mime: String?) {
        val name = URLUtil.guessFileName(url, disposition, mime)
        val type = mime?.substringBefore(';')?.trim()?.ifEmpty { null } ?: LocalEngine.mime(name).substringBefore(';')
        pendingSave = url
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(type)
            .putExtra(Intent.EXTRA_TITLE, name)
        try {
            startActivityForResult(intent, REQ_SAVE)
        } catch (e: ActivityNotFoundException) {
            pendingSave = null
            toast(tr("Geen app gevonden om het bestand op te slaan", "No app found to save the file"))
        }
    }

    private fun saveLocal(resultCode: Int, target: Uri?) {
        val url = pendingSave ?: return
        pendingSave = null
        if (resultCode != RESULT_OK || target == null) return
        val app = applicationContext
        thread(name = "save") {
            val msg = try {
                val resp = LocalEngine.call(app, "GET", url.removePrefix(LocalEngine.ORIGIN), null, null)
                if (resp.status !in 200..299) {
                    tr("Opslaan mislukt: ", "Saving failed: ") + (try { JSONObject(String(resp.body)).optString("detail") } catch (e: Exception) { "" }).ifEmpty { "fout ${resp.status}" }
                } else {
                    val out = contentResolver.openOutputStream(target) ?: throw IllegalStateException("kan niet schrijven")
                    out.use { if (resp is nl.filamentwiel.core.api.FileResponse) resp.file.inputStream().use { i -> i.copyTo(it) } else it.write(resp.body) }
                    "Opgeslagen"
                }
            } catch (e: Exception) {
                tr("Opslaan mislukt: ", "Saving failed: ") + (e.message ?: e.javaClass.simpleName)
            }
            runOnUiThread { toast(msg) }
        }
    }

    private fun openExternal(intent: Intent) {
        try {
            startActivity(intent)
        } catch (e: ActivityNotFoundException) {
            toast(tr("Geen app gevonden die deze link opent", "No app found that opens this link"))
        }
    }

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_LONG).show()
    private fun tr(nl: String, en: String) = Lang.t(this, nl, en)

    /** Nieuwe taal: kanaalnamen, widget en lopende meldingen meteen bijwerken. */
    private fun applyLang(lang: String) {
        if (!Lang.set(this, lang)) return
        Notifier.channels(this)
        FilamentWidget.refresh(this)
        Sync.runAsync(this)
    }

    // ---------- back-up naar een map naar keuze (telefoon-modus) ----------

    private fun folderChosen(resultCode: Int, tree: Uri?) {
        if (resultCode != RESULT_OK || tree == null) { backupFolderChanged(); return }
        try { BackupFolder.set(this, tree) } catch (e: Exception) { toast(tr("Map niet te gebruiken: ${e.message}", "Folder cannot be used: ${e.message}")); return }
        syncBackupFolder()
    }

    private fun syncBackupFolder() {
        val app = applicationContext
        backupFolderChanged()
        kotlin.concurrent.thread(name = "backup-folder") {
            BackupFolder.sync(app)
            runOnUiThread { backupFolderChanged() }
        }
    }

    private fun backupFolderChanged() =
        js("window.__backupFolder && window.__backupFolder(${BackupFolder.status(this)})", localOnly = true)

    // ---------- bruggen naar JavaScript ----------

    /** window.FilamentAndroid: alleen op pagina's van de eigen server (zie app/static/android.js). */
    private inner class AppBridge {
        private fun allowed() = isServerPage()

        @JavascriptInterface fun version(): String = BuildConfig.VERSION_NAME

        /** Knop "Opnieuw verbinden" in de balk van de offline kopie. */
        @JavascriptInterface fun reconnect() {
            if (allowed()) runOnUiThread { handler.removeCallbacks(retry); tryReconnect(manual = true) }
        }

        /** QR-code scannen; resultaat via window.__qrResult(tekst, fout). */
        @JavascriptInterface fun scanQr() {
            if (!allowed()) return
            runOnUiThread {
                QrScanner.scan(this@MainActivity) { text, error ->
                    if (text == null && error == null) return@scan
                    js("window.__qrResult && window.__qrResult(${if (text != null) JSONObject.quote(text) else "null"}, ${if (error != null) JSONObject.quote(error) else "null"})", serverOnly = true)
                }
            }
        }

        @JavascriptInterface fun nfcState(): String = if (allowed()) nfc.state() else "none"

        @JavascriptInterface fun openNfcSettings() {
            if (allowed()) runOnUiThread { openExternal(Intent(Settings.ACTION_NFC_SETTINGS)) }
        }

        @JavascriptInterface fun writeUrl(id: Int, url: String) {
            if (allowed()) nfc.requestWrite(id, url)
        }

        @JavascriptInterface fun cancelWrite(id: Int) = nfc.cancelWrite(id)

        @JavascriptInterface fun print(title: String) {
            if (!allowed()) return
            runOnUiThread {
                val pm = getSystemService(PrintManager::class.java) ?: return@runOnUiThread
                pm.print(title, web.createPrintDocumentAdapter(title), PrintAttributes.Builder().build())
            }
        }

        @JavascriptInterface fun setDark(isDark: Boolean) {
            if (allowed()) runOnUiThread { applyTheme(isDark) }
        }

        @JavascriptInterface fun openSettings() {
            if (allowed()) runOnUiThread { showSetup("form") }
        }

        /** Tekst delen via het Android-deelmenu (bestellijst). */
        @JavascriptInterface fun shareText(text: String) {
            if (!allowed()) return
            runOnUiThread {
                val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
                    .putExtra(Intent.EXTRA_SUBJECT, tr("Bestellijst", "Shopping list"))
                openExternal(Intent.createChooser(send, tr("Bestellijst delen", "Share shopping list")))
            }
        }

        /** Taal van de webapp (app/static/i18n.js); de app-eigen teksten volgen. */
        @JavascriptInterface fun setLang(lang: String) {
            if (allowed()) runOnUiThread { applyLang(lang) }
        }

        @JavascriptInterface fun lang(): String = Lang.stored(this@MainActivity) ?: ""

        /** Back-up naar map (alleen telefoon-modus). Toestand als JSON; wijzigingen via window.__backupFolder. */
        @JavascriptInterface fun backupFolder(): String = if (isLocalPage()) BackupFolder.status(this@MainActivity) else "null"

        @JavascriptInterface fun chooseBackupFolder() {
            if (isLocalPage()) runOnUiThread {
                try { startActivityForResult(BackupFolder.intent(), REQ_FOLDER) } catch (e: Exception) { toast(tr("Geen bestandskiezer gevonden", "No file picker found")) }
            }
        }

        @JavascriptInterface fun syncBackupFolder() {
            if (isLocalPage()) runOnUiThread { this@MainActivity.syncBackupFolder() }
        }

        @JavascriptInterface fun clearBackupFolder() {
            if (isLocalPage()) runOnUiThread { BackupFolder.clear(this@MainActivity); backupFolderChanged() }
        }
    }

    /** window.FilamentSetup: alleen op het verbindscherm uit de app zelf (assets/setup). */
    private inner class SetupBridge {
        private fun allowed() = isSetupPage()

        @JavascriptInterface fun config(): String {
            if (!allowed()) return "{}"
            return JSONObject().put("local", config.local).put("remote", config.remote).put("last", config.last)
                .put("useLocal", config.useLocal).put("app", BuildConfig.VERSION_NAME).put("lang", Lang.code(this@MainActivity)).toString()
        }

        @JavascriptInterface fun normalize(raw: String): String = ServerConfig.normalize(raw) ?: ""

        /** Taalknop op het verbindscherm; geldt ook voor de webapp (via android.js bij het laden). */
        @JavascriptInterface fun setLang(lang: String) {
            if (allowed()) runOnUiThread { applyLang(lang); web.reload() }
        }

        @JavascriptInterface fun test(id: Int, url: String) {
            if (!allowed()) return
            thread(name = "test") {
                val h = ServerConfig.health(url, 4000, 8000)
                val json = h.toJson().apply { h.error?.let { put("error", Lang.server(this@MainActivity, it)) } }
                runOnUiThread { js("window.__setupTested($id, $json)", setupOnly = true) }
            }
        }

        @JavascriptInterface fun discover(id: Int) {
            if (!allowed()) return
            thread(name = "discover") {
                val found = ServerConfig.discover(this@MainActivity)
                val list = JSONArray(found.map { it.toJson() })
                runOnUiThread { js("window.__setupFound($id, $list)", setupOnly = true) }
            }
        }

        @JavascriptInterface fun save(local: String, remote: String) {
            if (!allowed()) return
            config.local = ServerConfig.normalize(local)
            config.remote = ServerConfig.normalize(remote)
            runOnUiThread {
                if (config.isEmpty) showSetup("form", tr("Vul minstens één adres in", "Fill in at least one address"))
                else { config.useLocal = false; connect() }
            }
        }

        /** Gegevens op deze telefoon (geen server). */
        @JavascriptInterface fun useLocal() {
            if (!allowed()) return
            config.useLocal = true
            runOnUiThread { openLocal() }
        }

        @JavascriptInterface fun retry() {
            if (allowed()) runOnUiThread { if (config.needsSetup) showSetup("form") else start() }
        }

        @JavascriptInterface fun hasConfig(): Boolean = allowed() && !config.needsSetup
    }

    /**
     * window.FilamentLocal: fetch("/api/…") van de webapp in de lokale modus (zie app/static/android.js).
     * Een WebView geeft de body van een POST niet door aan shouldInterceptRequest; daarom deze brug.
     * Het antwoord gaat terug via window.__localReply(id, status, headers, body-in-base64).
     */
    private inner class LocalBridge {
        @JavascriptInterface fun call(id: Int, method: String, url: String, contentType: String, body: String) {
            if (!isLocalPage()) return
            val app = applicationContext
            thread(name = "local-call") {
                val data = if (body.isEmpty()) null else android.util.Base64.decode(body, android.util.Base64.DEFAULT)
                val resp = LocalEngine.call(app, method, url, contentType, data)
                val headers = LocalEngine.headersJson(resp).toString()
                val b64 = LocalEngine.base64(LocalEngine.bytes(resp))
                runOnUiThread {
                    js("window.__localReply && window.__localReply($id, ${resp.status}, $headers, \"$b64\")", localOnly = true)
                }
            }
        }
    }

    companion object {
        private const val REQ_FILE = 1
        private const val REQ_NOTIFY = 2
        private const val REQ_SAVE = 3
        private const val REQ_FOLDER = 4

        /** Onderdelen die de webapp opent met ?open=… (zie openFromShortcut in app/static/app.js). */
        private val OPEN = setOf("today", "stock", "match", "scan", "search", "new")
        private val PATH = Regex("^/[A-Za-z0-9._~%-]+(/[A-Za-z0-9._~%-]+)*$")

        fun openIntent(context: Context, what: String?, path: String?): Intent =
            Intent(context, MainActivity::class.java)
                .setAction(Intent.ACTION_VIEW)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .apply {
                    if (what != null) putExtra("open", what)
                    if (path != null) putExtra("path", path)
                }

        /**
         * Pad op de eigen server voor een intent, of null. De activity is exported, dus alleen bekende
         * onderdelen en eenvoudige paden (geen query, geen "//", geen ".."): nooit een andere host.
         */
        const val RETRY_MS = 30_000L
        const val COPY_EVERY_MS = 5 * 60_000L

        fun targetOf(intent: Intent?): String? {
            if (intent == null) return null
            intent.getStringExtra("open")?.let { return if (it in OPEN) "/?open=$it" else null }
            intent.getStringExtra("path")?.let { p -> return p.takeIf { PATH.matches(it) && ".." !in it } }
            // QR-label uit de app zonder server: filamentwiel://f/F012
            intent.data?.takeIf { it.scheme == "filamentwiel" }?.let { uri -> Links.idFrom(uri.toString())?.let { return "/f/$it" } }
            return null
        }
    }
}
