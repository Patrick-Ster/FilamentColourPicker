package nl.filamentwiel.core.model

import io.nayuki.qrcodegen.QrCode
import java.math.BigDecimal
import java.math.RoundingMode
import java.net.URLEncoder

/** Port van app/labels.py: printbare pagina met een QR-label per filament. */
object Labels {
    /** Adres in de QR-codes als de app zonder server draait: filamentwiel://f/F012 opent de Android-app. */
    const val APP_LINK_BASE = "filamentwiel:/"

    val URL_RE = Regex("""^https?://[A-Za-z0-9.\-:\[\]]+(/[\w.\-/]*)?$""")
    const val MAX_LABELS = 1000

    data class Sheet(val name: String, val cols: Int = 1, val rows: Int = 1, val w: Double = 50.0, val h: Double = 30.0,
                     val top: Double = 0.0, val left: Double = 0.0, val gapX: Double = 0.0, val gapY: Double = 0.0, val roll: Boolean = false) {
        val perPage get() = cols * rows
    }

    val FORMATS = linkedMapOf(
        "a4-24" to Sheet("A4 · 24 per vel · 70 × 37 mm (bv. Avery 3474)", 3, 8, 70.0, 37.0, top = 0.5),
        "a4-14" to Sheet("A4 · 14 per vel · 99,1 × 38,1 mm (bv. Avery L7163)", 2, 7, 99.1, 38.1, top = 15.15, left = 4.65, gapX = 2.5),
        "a4-40" to Sheet("A4 · 40 per vel · 48,5 × 25,4 mm (bv. Avery 3657)", 4, 10, 48.5, 25.4, top = 21.5, left = 8.0),
        "roll" to Sheet("Labelprinter (rol of losse labels)", roll = true),
    )

    fun sheetFor(fmt: String, w: Double?, h: Double?): Sheet {
        val base = FORMATS[fmt] ?: FORMATS["a4-24"]!!
        if (base.roll) {
            val ww = minOf(maxOf(w?.takeIf { it != 0.0 } ?: base.w, 20.0), 150.0)
            val hh = minOf(maxOf(h?.takeIf { it != 0.0 } ?: base.h, 12.0), 150.0)
            return Sheet(base.name, w = ww, h = hh, roll = true)
        }
        return base
    }

    fun cleanBase(url: String?, fallback: String): String {
        val u = (url ?: "").trim().trimEnd('/')
        if (u.isNotEmpty() && URL_RE.matches(u)) return u
        return fallback.trimEnd('/')
    }

    fun qrSvg(data: String): String {
        val q = QrCode.encodeText(data, QrCode.Ecc.MEDIUM)
        val border = 2
        val size = q.size + 2 * border
        val d = StringBuilder()
        var px = 0; var py = 0
        for (y in 0 until q.size) {
            var x = 0
            while (x < q.size) {
                if (!q.getModule(x, y)) { x++; continue }
                var len = 0
                while (x + len < q.size && q.getModule(x + len, y)) len++
                val ax = x + border; val ay = y + border
                if (d.isEmpty()) d.append("M$ax ${ay}.5") else d.append("m${ax - px} ${ay - py}")
                d.append("h$len")
                px = ax + len; py = ay
                x += len
            }
        }
        return "<svg viewBox=\"0 0 $size $size\" class=\"qr\"><path class=\"qrline\" stroke=\"#000\" d=\"$d\"/></svg>"
    }

    fun esc(s: Any?): String = (s?.toString() ?: "None").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        .replace("\"", "&quot;").replace("'", "&#x27;")

    private fun truthy(v: Any?) = Transfer.truthy(v)

    fun temps(f: Map<String, Any?>): String {
        val parts = mutableListOf<String>()
        val n1 = f["nozzle_temp_first"]; val n2 = f["nozzle_temp"]
        if (truthy(n2) || truthy(n1)) {
            parts += if (truthy(n1) && truthy(n2) && !pyEq(n1, n2)) "$n1/$n2 °C" else "${if (truthy(n2)) n2 else n1} °C"
        }
        if (truthy(f["bed_temp"])) parts += "bed ${f["bed_temp"]}"
        return parts.joinToString(" · ")
    }

    fun labelHtml(f: Map<String, Any?>, base: String, showTemps: Boolean, showColor: Boolean): String {
        val extra = if (showTemps) temps(f) else ""
        val swatch = if (showColor) "<span class=\"sw\" style=\"background:${esc(f["color_hex"])}\"></span>" else ""
        return "<div class=\"label\" data-id=\"${esc(f["id"])}\">" +
            "<div class=\"qrbox\">${qrSvg("$base/f/${f["id"]}")}</div>" +
            "<div class=\"txt\"><div class=\"id\">$swatch${esc(f["id"])}</div>" +
            "<div class=\"l2\">${esc("${f["brand"]} ${f["material"]}")}</div><div class=\"l3\">${esc(f["color_name"])}</div>" +
            (if (extra.isNotEmpty()) "<div class=\"l4\">${esc(extra)}</div>" else "") + "</div></div>"
    }

    private fun fx(v: Double, n: Int) = BigDecimal(v).setScale(n, RoundingMode.HALF_EVEN).toPlainString()

    /** f"{v:g}" (6 significante cijfers). */
    fun g(v: Double): String {
        val bd = BigDecimal(v).round(java.math.MathContext(6, RoundingMode.HALF_EVEN)).stripTrailingZeros()
        return if (bd.scale() <= 0) bd.toBigInteger().toString() else bd.toPlainString()
    }

    /** Python str(float) voor CSS-maten: 70.0, 99.1, 0.5 */
    private fun f(v: Double) = PyJson.num(v)

    fun pageCss(s: Sheet): String {
        val pad = maxOf(1.2, minOf(2.5, s.h * 0.07))
        val qr = minOf(s.h - 2 * pad, s.w * 0.48)
        val k = minOf(s.h / 37, s.w / 70 * 1.25)
        val page: String; val grid: String
        if (s.roll) {
            page = "@page { size: ${f(s.w)}mm ${f(s.h)}mm; margin: 0; }"
            grid = ".sheet { width: ${f(s.w)}mm; height: ${f(s.h)}mm; }"
        } else {
            page = "@page { size: A4; margin: 0; }"
            grid = ".sheet { width: 210mm; height: 297mm; padding: ${f(s.top)}mm 0 0 ${f(s.left)}mm;" +
                " display: grid; grid-template-columns: repeat(${s.cols}, ${f(s.w)}mm);" +
                " grid-auto-rows: ${f(s.h)}mm; column-gap: ${f(s.gapX)}mm; row-gap: ${f(s.gapY)}mm; align-content: start; }"
        }
        return """$page
$grid
.label { width: ${f(s.w)}mm; height: ${f(s.h)}mm; padding: ${f(pad)}mm; display: flex; gap: ${f(pad)}mm; align-items: center; overflow: hidden; }
.qrbox { width: ${fx(qr, 2)}mm; height: ${fx(qr, 2)}mm; flex: none; }
.qrbox svg { width: 100%; height: 100%; display: block; shape-rendering: crispEdges; }
.txt { min-width: 0; line-height: 1.15; }
.id { font: 700 ${fx(13 * k, 1)}pt/1.1 ui-monospace, "SF Mono", Menlo, Consolas, monospace; display: flex; align-items: center; gap: ${fx(1.2 * k, 2)}mm; }
.sw { width: ${fx(3.2 * k, 2)}mm; height: ${fx(3.2 * k, 2)}mm; border-radius: 50%; border: .2mm solid #000; flex: none; }
.l2, .l3, .l4 { font-size: ${fx(8.5 * k, 1)}pt; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.l3 { font-weight: 600; }
.l4 { font-size: ${fx(7.5 * k, 1)}pt; color: #333; }
"""
    }

    fun renderPage(
        filaments0: List<Map<String, Any?>>, allFilaments: List<Map<String, Any?>>, materials: List<String>, sheet: Sheet,
        fmt: String, which: String, material: String, archived: Boolean, start0: Long, showTemps: Boolean, showColor: Boolean,
        base: String, chosen: List<String>, version: String,
    ): String {
        val filaments = filaments0.take(MAX_LABELS)
        val per = sheet.perPage
        val start = if (sheet.roll) 1 else minOf(maxOf(start0, 1L), per.toLong()).toInt()
        val cells: List<Map<String, Any?>?> = List(start - 1) { null } + filaments
        val pages = if (filaments.isNotEmpty()) cells.chunked(per) else emptyList()
        val body = pages.joinToString("") { page ->
            "<section class=\"sheet\">" + page.joinToString("") { f -> if (f == null) "<div class=\"label skip\"></div>" else labelHtml(f, base, showTemps, showColor) } + "</section>"
        }.ifEmpty { "<p class=\"empty\">Geen filamenten bij deze keuze.</p>" }

        fun opt(value: String, label: String, current: String) =
            "<option value=\"${esc(value)}\"${if (value == current) " selected" else ""}>${esc(label)}</option>"

        val chosenSet = chosen.toSet()
        val idBoxes = allFilaments.joinToString("") { f ->
            "<label><input type=\"checkbox\" name=\"id\" value=\"${esc(f["id"])}\"${if (f["id"] in chosenSet) " checked" else ""}>" +
                "${esc(f["id"])} ${esc(f["brand"])} ${esc(f["material"])} ${esc(f["color_name"])}</label>"
        }
        val unit = if (filaments.size == 1) "label" else "labels"
        var summary = if (sheet.roll) "${filaments.size} $unit, elk op een eigen pagina van ${g(sheet.w)} × ${g(sheet.h)} mm."
        else {
            val n = pages.size
            "${filaments.size} $unit op $n vel${if (n == 1) "" else "len"}" + (if (start > 1) ", beginnend bij label $start" else "") + "."
        }
        summary += " Afdrukken op 100 % (werkelijke grootte), zonder marges en zonder kop- en voetteksten."
        val hostWarn = if (Regex("""^https?://(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)""").containsMatchIn(base))
            "<p class=\"summary warn\">Het adres in de QR-code is een thuisnetwerkadres: scannen werkt dan alleen thuis. " +
                "Vul je cloudflared-adres in om ook onderweg te scannen.</p>"
            else if (base.startsWith("filamentwiel:"))
                "<p class=\"summary\">De QR-codes openen de Android-app (<code>filamentwiel://f/F012</code>): scan ze in de app " +
                    "met <strong>Meer → QR-code scannen</strong>, of met de camera als die de app aanbiedt. Heb je een eigen server " +
                    "met een openbaar adres, vul dat dan hier in.</p>"
            else ""
        val rollW = if (sheet.roll) g(sheet.w) else FORMATS["roll"]!!.w.toInt().toString()
        val rollH = if (sheet.roll) g(sheet.h) else FORMATS["roll"]!!.h.toInt().toString()
        val rollFields =
            "<label${if (sheet.roll) "" else " hidden"}>Breedte (mm)<input type=\"number\" name=\"w\" min=\"20\" max=\"150\" step=\"1\" value=\"$rollW\"></label>" +
            "<label${if (sheet.roll) "" else " hidden"}>Hoogte (mm)<input type=\"number\" name=\"h\" min=\"12\" max=\"150\" step=\"1\" value=\"$rollH\"></label>" +
            "<label${if (sheet.roll) " hidden" else ""}>Begin bij label<input type=\"number\" name=\"start\" min=\"1\" max=\"$per\" value=\"$start\" " +
            "title=\"Voor een deels gebruikt vel: sla de eerste labels over\"></label>"
        val formats = FORMATS.entries.joinToString("") { (k, v) -> opt(k, v.name, fmt) }
        val mats = materials.joinToString("") { opt(it, it, material) }
        return """<!DOCTYPE html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Labels · Filament-wiel</title>
<link rel="icon" href="/static/icons/favicon.png">
<script src="/static/android.js"></script>
<script type="module">import("/static/i18n.js").then((m) => m.startI18n());</script>
<style>${LabelAssets.SCREEN_CSS}${pageCss(sheet)}</style>
</head>
<body>
<header class="controls">
  <form method="get" action="/labels" id="opts">
    <h1>QR-labels <a href="/">terug naar de app</a></h1>
    <label>Formaat<select name="format">$formats</select></label>
    $rollFields
    <label>Welke<select name="which">${opt("all", "Alle filamenten", which)}${opt("stock", "Met voorraad", which)}${opt("selected", "Gekozen (hieronder)", which)}</select></label>
    <label>Materiaal<select name="material">${opt("", "Alle", material)}$mats</select></label>
    <label class="check"><input type="checkbox" name="archived" value="1"${if (archived) " checked" else ""}>gearchiveerde ook</label>
    <label class="check"><input type="checkbox" name="temps" value="1"${if (showTemps) " checked" else ""}>temperaturen</label>
    <label class="check"><input type="checkbox" name="color" value="1"${if (showColor) " checked" else ""}>kleurbolletje</label>
    <label>Adres in de QR-code<input type="url" name="base" value="${esc(base)}" placeholder="https://filament.voorbeeld.nl"></label>
    <button type="submit" id="apply">Bijwerken</button>
    <button type="button" class="primary js-only" id="print">Afdrukken</button>
    <details${if (which == "selected") " open" else ""}><summary>Filamenten kiezen (${chosenSet.size} gekozen)</summary><div class="ids">$idBoxes</div></details>
    <p class="summary" id="summary">${esc(summary)}</p>
    $hostWarn
  </form>
</header>
<main class="sheets" data-version="${esc(version)}">$body</main>
<script>
${LabelAssets.SCRIPT}</script>
</body>
</html>"""
    }

    fun encode(s: String): String = URLEncoder.encode(s, "UTF-8")
}
