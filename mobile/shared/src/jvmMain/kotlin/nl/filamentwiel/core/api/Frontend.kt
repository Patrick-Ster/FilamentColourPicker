package nl.filamentwiel.core.api

import nl.filamentwiel.core.model.Labels
import nl.filamentwiel.core.model.PyJson

/** render_index en render_sw van de server: index.html en sw.js met versie en cache-busting. */
object Frontend {
    fun token(version: String, build: String?): String =
        "$version-${build ?: "app"}".map { if (it.isLetterOrDigit() || it in ".-") it else '-' }.joinToString("")

    fun renderIndex(page0: String, modules: List<String>, version: String, build: String?, token: String): String {
        val importmap = PyJson.dumps(mapOf("imports" to modules.sorted().associate { "/static/$it" to "/static/$it?v=$token" }))
        var page = page0.replace("href=\"/static/style.css\"", "href=\"/static/style.css?v=$token\"")
        page = page.replace("/static/icons.svg#", "/static/icons.svg?v=$token#")
        page = page.replaceFirst("<head>", "<head>\n  <meta name=\"asset-version\" content=\"$token\">")
        page = page.replace("<script type=\"module\" src=\"/static/app.js\"></script>",
            "<script type=\"importmap\">$importmap</script>\n  <script type=\"module\" src=\"/static/app.js?v=$token\"></script>")
        val label = "Filament-wiel v$version" + (if (build != null) " · build $build" else "")
        page = page.replace("<span id=\"version\"></span>",
            "<span id=\"version\" data-version=\"${Labels.esc(version)}\" data-build=\"${Labels.esc(build ?: "")}\">${Labels.esc(label)}</span>")
        return page
    }

    fun renderSw(src: String, modules: List<String>, fonts: List<String>, token: String): String {
        val files = mutableListOf("/", "/static/manifest.webmanifest", "/static/style.css?v=$token", "/static/icons.svg?v=$token")
        files += modules.sorted().map { "/static/$it?v=$token" }
        files += fonts.sorted().map { "/static/fonts/$it" }
        files += listOf("/static/icons/icon-192.png", "/static/icons/favicon.png")
        return src.replace("__VERSION__", token).replace("__PRECACHE__", PyJson.dumps(files))
    }
}
