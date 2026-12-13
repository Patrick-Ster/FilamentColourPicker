package nl.filamentwiel.core.model

import nl.filamentwiel.core.api.Field
import nl.filamentwiel.core.api.Kind
import nl.filamentwiel.core.api.Model
import nl.filamentwiel.core.api.ValueErr
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.pow
import kotlin.math.sin

/** Port van app/advice.py: printadvies met vaste regels (materiaal per toepassing, printer, kleurrelatie). */
object Advice {
    private val TYPICAL = mapOf("PLA" to (210 to 60), "PETG" to (240 to 80), "ABS" to (250 to 100), "ASA" to (255 to 100),
        "PC" to (280 to 110), "PA" to (270 to 80), "TPU" to (225 to 50), "PP" to (240 to 90))
    private val NEEDS_ENCLOSURE = setOf("ABS", "ASA", "PC", "PA")

    fun family(material: String?): String? {
        val m = (material ?: "").uppercase()
        val first = Regex("[A-Z]+").find(m)?.value ?: ""
        if (first.startsWith("TPU") || first.startsWith("TPE") || "FLEX" in m) return "TPU"
        if (first.startsWith("PET")) return "PETG"
        if (first in setOf("ASA", "ABS", "PC", "PP", "PLA")) return first
        if (first == "PA" || "NYLON" in m) return "PA"
        return null
    }

    fun fibre(material: String?): Boolean = Regex("(^|[^A-Z])(CF|GF)([^A-Z]|$)").containsMatchIn((material ?: "").uppercase())

    class Purpose(val label: String, val materials: Map<String, Pair<Int, String?>>, val color: String?, val tips: List<String>)

    val PURPOSES: LinkedHashMap<String, Purpose> = linkedMapOf(
        "buiten" to Purpose("Buiten / in de zon", mapOf(
            "ASA" to (3 to "UV-bestendig, blijft stevig in de zon"), "PETG" to (2 to "redelijk UV-bestendig, wordt zacht rond 70 °C"),
            "ABS" to (2 to "hittebestendig, verkleurt en wordt bros in uv-licht"), "PC" to (2 to "sterk en hittebestendig"),
            "PP" to (2 to "waterbestendig, matig uv-bestendig"), "TPU" to (2 to "flexibel en weerbestendig"),
            "PA" to (1 to "neemt vocht op en vervormt buiten"),
            "PLA" to (0 to "wordt zacht in de zon (vanaf ongeveer 55 °C) en verweert")), "light", listOf(
            "Lichte kleuren blijven in de zon koeler en verkleuren minder zichtbaar dan donkere.",
            "ASA is de beste keuze voor buiten; PETG is een redelijk alternatief zonder behuizing.")),
        "warm" to Purpose("Warm (auto, bij een motor of lamp)", mapOf(
            "PC" to (3 to "blijft stevig tot ruim 110 °C"), "ASA" to (3 to "blijft stevig tot ongeveer 95 °C"),
            "ABS" to (3 to "blijft stevig tot ongeveer 95 °C"), "PA" to (2 to "hittebestendig, neemt vocht op"),
            "PP" to (2 to "blijft stevig tot ongeveer 90 °C"), "PETG" to (1 to "wordt zacht rond 70 °C: niet achter een autoruit"),
            "TPU" to (1 to "wordt zacht bij hitte"), "PLA" to (0 to "wordt zacht vanaf ongeveer 55 °C")), "light", listOf(
            "In een auto in de zon wordt het binnen al snel 70 °C of meer; donker filament wordt nog warmer.",
            "Laat ABS, ASA en PC liefst in een behuizing printen: ze krimpen en trekken krom.")),
        "water" to Purpose("Water / vaatwasser", mapOf(
            "PP" to (3 to "waterdicht en bestand tegen heet water"), "PC" to (2 to "bestand tegen heet water"),
            "ASA" to (2 to "waterbestendig en hittebestendig"), "ABS" to (2 to "waterbestendig en hittebestendig"),
            "PETG" to (2 to "waterdicht; in de vaatwasser alleen op een lage stand"), "TPU" to (1 to "waterbestendig, wordt zacht in heet water"),
            "PA" to (0 to "neemt water op en verliest stevigheid"), "PLA" to (0 to "vervormt in heet water")), null, listOf(
            "Waterdicht printen: meer wanden (4 of meer), iets hogere temperatuur en een kleinere laaghoogte.")),
        "voedsel" to Purpose("Contact met voedsel", mapOf(
            "PETG" to (2 to "geschikt voor kort contact als het filament gecertificeerd is"),
            "PP" to (2 to "geschikt voor kort contact als het filament gecertificeerd is"),
            "PLA" to (1 to "alleen kort contact met droog voedsel; niet afwassen met heet water"),
            "ABS" to (0 to "niet voor voedsel"), "ASA" to (0 to "niet voor voedsel"), "PC" to (0 to "niet voor voedsel"),
            "PA" to (0 to "niet voor voedsel"), "TPU" to (0 to "niet voor voedsel")), "natural", listOf(
            "Een FDM-print is nooit helemaal voedselveilig: in de groeven tussen de lagen blijven bacteriën zitten.",
            "Gebruik ongekleurd filament met een voedselcertificaat, een roestvrijstalen nozzle en alleen kort contact.")),
        "flexibel" to Purpose("Flexibel / demping", mapOf(
            "TPU" to (3 to "rubberachtig, buigt en veert terug"), "PP" to (1 to "buigzaam (scharnieren), niet elastisch"),
            "PA" to (1 to "taai en iets buigzaam"), "PETG" to (0 to "te stijf"), "PLA" to (0 to "te stijf en bros"),
            "ABS" to (0 to "te stijf"), "ASA" to (0 to "te stijf"), "PC" to (0 to "te stijf")), null, listOf(
            "TPU print het best langzaam (20–30 mm/s) en met een direct-drive extruder; met een bowden-buis lukt zachte TPU vaak niet.")),
        "sterk" to Purpose("Sterk / functioneel onderdeel", mapOf(
            "PA" to (3 to "taai en slijtvast"), "PC" to (3 to "zeer sterk en slagvast"), "PETG" to (3 to "taai, breekt niet snel"),
            "ABS" to (2 to "taai en hittebestendig"), "ASA" to (2 to "taai en hittebestendig"), "PP" to (1 to "taai maar slap"),
            "TPU" to (1 to "breekt niet, maar buigt"), "PLA" to (1 to "stijf maar bros, vervormt onder blijvende belasting")), "plain", listOf(
            "Kleur maakt voor de sterkte weinig uit, maar silk, glitter en sterk gepigmenteerd filament zijn iets zwakker.",
            "Sterkte zit vooral in de printrichting, het aantal wanden en de temperatuur.")),
        "licht" to Purpose("Lamp / lichtkap", mapOf(
            "PETG" to (3 to "doorschijnend en bestand tegen de warmte van een lamp"), "PC" to (2 to "doorschijnend en hittebestendig"),
            "PLA" to (2 to "alleen met een led-lamp: wordt zacht bij warmte"), "PP" to (1 to null), "ABS" to (1 to null),
            "ASA" to (1 to null), "PA" to (1 to null), "TPU" to (1 to null)), "translucent", listOf(
            "Wit of naturel geeft het meeste en het gelijkmatigste licht; transparant toont de lagen en de led.",
            "Gebruik een led-lamp: een gloeilamp of halogeen wordt te warm voor PLA.")),
        "decoratie" to Purpose("Decoratie / cadeau", mapOf(
            "PLA" to (3 to "makkelijk te printen, veel kleuren en afwerkingen"), "PETG" to (2 to "glanzend, iets lastiger te printen"),
            "ABS" to (1 to null), "ASA" to (1 to null), "PC" to (1 to null), "PA" to (1 to null), "PP" to (1 to null), "TPU" to (1 to null)), "fancy", listOf(
            "Silk, glitter en meerkleurenfilament vallen meer op dan een effen kleur.",
            "Kies een kleur bij de ruimte of het voorwerp met ‘Bij een kleur laten passen’.")),
        "speelgoed" to Purpose("Speelgoed", mapOf(
            "PLA" to (3 to "stijf en veilig om te printen"), "PETG" to (3 to "taai, breekt niet snel"), "TPU" to (2 to "zacht en onbreekbaar"),
            "ABS" to (2 to "taai"), "ASA" to (2 to "taai"), "PP" to (2 to "taai"), "PC" to (1 to null), "PA" to (1 to null)), "bright", listOf(
            "Felle, verzadigde kleuren zijn voor kinderen het aantrekkelijkst.",
            "Kleine losse onderdelen zijn verstikkingsgevaar voor kinderen onder de 3 jaar.")),
        "miniatuur" to Purpose("Miniatuur / detail om te schilderen", mapOf(
            "PLA" to (3 to "fijne details, makkelijk te schilderen"), "PETG" to (1 to "minder scherpe details"),
            "ABS" to (1 to "goed te schuren en te verlijmen"), "ASA" to (1 to null), "PC" to (1 to null), "PA" to (1 to null),
            "PP" to (0 to "verf hecht er slecht op"), "TPU" to (0 to "te zacht voor fijne details")), "grey", listOf(
            "Lichtgrijs laat de details het best zien en is een goede ondergrond voor verf.",
            "Gebruik een kleine nozzle (0,2–0,25 mm) en lage laaghoogte voor de fijnste details.")),
        "prototype" to Purpose("Prototype / testprint", mapOf(
            "PLA" to (3 to "goedkoop en snel"), "PETG" to (2 to "taaier, iets trager"), "ABS" to (1 to null), "ASA" to (1 to null),
            "PC" to (1 to null), "PA" to (1 to null), "PP" to (1 to null), "TPU" to (1 to null)), "cheap", listOf(
            "Gebruik voor een testprint de goedkoopste spool of een restje dat toch op moet.")),
    )

    val RELATIONS = linkedMapOf(
        "zelfde" to "zelfde kleur", "harmonie" to "harmonie (verwante tinten)", "complementair" to "complementair (tegenovergesteld)",
        "contrast" to "contrast (licht tegen donker)", "neutraal" to "neutrale kleur erbij",
    )

    val PRINTER_DEFAULT: LinkedHashMap<String, Any?> get() = linkedMapOf("name" to null, "enclosed" to false, "max_nozzle" to 260L, "max_bed" to 100L)

    // ---------- kleur ----------
    private fun mod360(x: Double): Double { val r = x % 360.0; return if (r < 0) r + 360.0 else r }

    fun lch(hex: String): DoubleArray {
        val (l, a, b) = Colors.lab(hex).let { Triple(it[0], it[1], it[2]) }
        return doubleArrayOf(l, hypot(a, b), mod360(Math.toDegrees(atan2(b, a))))
    }

    private fun linToSrgb(c0: Double): Double {
        val c = c0.coerceIn(0.0, 1.0)
        return if (c <= 0.0031308) 12.92 * c else 1.055 * c.pow(1 / 2.4) - 0.055
    }

    fun lchToHex(l: Double, c0: Double, h: Double): String {
        var c = c0
        repeat(40) {
            val a = c * cos(Math.toRadians(h)); val b = c * sin(Math.toRadians(h))
            val fy = (l + 16) / 116; val fx = fy + a / 500; val fz = fy - b / 200
            fun inv(t: Double) = if (t.pow(3) > 216.0 / 24389) t.pow(3) else (116 * t - 16) / (24389.0 / 27)
            val x = inv(fx) * 0.95047; val y = inv(fy); val z = inv(fz) * 1.08883
            val r = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z
            val g = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z
            val bl = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z
            if (listOf(r, g, bl).all { it >= -0.001 && it <= 1.001 } || c < 1) {
                return "#" + listOf(r, g, bl).joinToString("") { "%02X".format(floor(linToSrgb(it) * 255 + 0.5).toInt()) }
            }
            c *= 0.9
        }
        return "#808080"
    }

    fun targets(hex: String, relation: String): List<String> {
        val (l, c, h) = lch(hex).let { Triple(it[0], it[1], it[2]) }
        return when (relation) {
            "complementair" -> listOf(lchToHex(maxOf(l, 60.0), maxOf(c, 30.0), mod360(h + 180)))
            "harmonie" -> listOf(lchToHex(l, maxOf(c, 20.0), mod360(h - 30)), lchToHex(l, maxOf(c, 20.0), mod360(h + 30)))
            else -> listOf(Colors.normalizeHex(hex))
        }
    }

    fun relationScore(target: String, cand: String, relation: String): Double {
        if (relation == "zelfde") return maxOf(0.0, 1 - Colors.deltaE(Colors.lab(target), Colors.lab(cand)) / 30)
        val t = lch(target); val c = lch(cand)
        return when (relation) {
            "complementair", "harmonie" -> {
                val lab = Colors.lab(cand)
                val best = targets(target, relation).minOf { Colors.deltaE(Colors.lab(it), lab) }
                maxOf(0.0, 1 - best / 40)
            }
            "contrast" -> minOf(1.0, kotlin.math.abs(c[0] - t[0]) / 50)
            "neutraal" -> if (c[1] >= 12) 0.0 else minOf(1.0, 0.4 + kotlin.math.abs(c[0] - t[0]) / 80)
            else -> throw IllegalArgumentException(relation)
        }
    }

    private val NATURAL_WORDS = listOf("naturel", "natural", "transparant", "transparent", "clear", "helder", "ongekleurd")

    private fun named(f: Map<String, Any?>, words: List<String>): Boolean {
        val name = "${f["color_name"] ?: ""} ${f["name"] ?: ""}".lowercase()
        return words.any { it in name }
    }

    fun purposeColor(kind: String?, f: Map<String, Any?>, priceRank: Double?): Pair<Double, String?> {
        if (kind == null) return 0.5 to null
        val x = lch(f["color_hex"] as String); val l = x[0]; val c = x[1]
        val finish = f["finish"] as String?
        return when (kind) {
            "light" -> if (l >= 70) 1.0 to "lichte kleur: blijft koeler in de zon" else if (l < 35) 0.0 to "donkere kleur: wordt in de zon veel warmer" else 0.5 to null
            "natural" -> if (finish == "transparent" || named(f, NATURAL_WORDS)) 1.0 to "ongekleurd/naturel: geen pigment" else 0.2 to null
            "translucent" -> when {
                finish == "transparent" -> 1.0 to "doorschijnend"
                named(f, NATURAL_WORDS) || (l >= 85 && c < 10) -> 0.8 to "wit/naturel: verspreidt het licht"
                l < 35 -> 0.0 to "donker: laat bijna geen licht door"
                else -> 0.3 to null
            }
            "fancy" -> when (finish) {
                "silk" -> 1.0 to "silk: glanzend"; "glitter" -> 1.0 to "glitter"; "multicolor" -> 1.0 to "meerkleurig"
                else -> 0.5 to null
            }
            "bright" -> if (c >= 45) 1.0 to "felle kleur" else if (c < 15) 0.2 to null else 0.6 to null
            "grey" -> when {
                finish in setOf("silk", "glitter", "transparent", "multicolor") -> 0.0 to "afwerking verbergt details"
                c < 12 && l >= 45 && l <= 85 -> 1.0 to "lichtgrijs: details goed zichtbaar"
                c < 12 -> 0.6 to null
                else -> 0.4 to null
            }
            "plain" -> if (finish == "silk" || finish == "glitter") 0.2 to "silk/glitter is iets zwakker" else 0.7 to null
            "cheap" -> if (priceRank == null) 0.5 to null else (1 - priceRank) to (if (priceRank == 0.0) "goedkoopste per kg" else null)
            else -> throw IllegalArgumentException(kind)
        }
    }

    // ---------- invoer ----------
    val IN = Model(listOf(
        Field("purpose", Kind.STR, literal = PURPOSES.keys.toList()),
        Field("color_hex", Kind.STR, check = { v -> if (v == null || v == "") null else try { Colors.normalizeHex(v as String) } catch (e: Colors.InvalidHex) { throw ValueErr(e.message!!) } }),
        Field("relation", Kind.STR, nullable = false, default = "zelfde", literal = RELATIONS.keys.toList()),
        Field("grams", Kind.INT, ge = 1.0, le = 20000.0),
        Field("in_stock", Kind.BOOL, nullable = false, default = true),
        Field("limit", Kind.INT, nullable = false, default = 8L, ge = 1.0, le = 50.0),
    ), forbidExtra = true, strip = true)

    val PRINTER_IN = Model(listOf(
        Field("name", Kind.STR, maxLength = 60, check = { v -> if (v == "") null else v }),
        Field("enclosed", Kind.BOOL, nullable = false, default = false),
        Field("max_nozzle", Kind.INT, nullable = false, default = 260L, ge = 180.0, le = 500.0),
        Field("max_bed", Kind.INT, nullable = false, default = 100L, ge = 0.0, le = 150.0),
    ), forbidExtra = true, strip = true)

    // ---------- advies ----------
    private fun num(v: Any?): Long? = (v as? Number)?.toLong()

    fun printerCheck(f: Map<String, Any?>, fam: String?, printer: Map<String, Any?>): Pair<Boolean, List<String>> {
        val typical = TYPICAL[fam ?: ""]
        val own = listOfNotNull(num(f["nozzle_temp"]), num(f["nozzle_temp_first"])).filter { it != 0L }.maxOrNull()
        val nozzle = own ?: typical?.first?.toLong()
        val bed = num(f["bed_temp"])?.takeIf { it != 0L } ?: typical?.second?.toLong()
        val maxNozzle = num(printer["max_nozzle"])!!; val maxBed = num(printer["max_bed"])!!
        if (nozzle != null && nozzle > maxNozzle) return false to listOf("je printer haalt geen $nozzle °C (max. $maxNozzle °C)")
        if (bed != null && bed > maxBed) return false to listOf("je printbed haalt geen $bed °C (max. $maxBed °C)")
        val warnings = mutableListOf<String>()
        if (fam in NEEDS_ENCLOSURE && printer["enclosed"] != true) warnings += "zonder behuizing kans op kromtrekken en scheuren"
        if (fibre(f["material"] as String?)) warnings += "met vezels: gebruik een geharde nozzle"
        return true to warnings
    }

    @Suppress("UNCHECKED_CAST")
    fun advise(filaments: List<Map<String, Any?>>, data: Map<String, Any?>, printer: Map<String, Any?>, pricePerKg: Map<String, Double>): LinkedHashMap<String, Any?> {
        val purposeId = data["purpose"] as String?
        val purpose = purposeId?.let { PURPOSES[it] }
        val colorHex = data["color_hex"] as String?
        val relation = data["relation"] as String
        val grams = num(data["grams"])
        val inStock = data["in_stock"] as Boolean
        val limit = num(data["limit"])!!.toInt()
        val prices = pricePerKg.values.toSortedSet().toList()
        val out = mutableListOf<LinkedHashMap<String, Any?>>()
        val excluded = sortedMapOf<String, MutableList<String>>()
        for (f in filaments) {
            if (f["archived"] == true) continue
            val st = (f["stock"] as Map<String, Any?>?) ?: emptyMap()
            val state = (st["state"] as String?) ?: "unknown"
            val remaining = num(st["remaining"]) ?: 0L
            if (inStock && state !in listOf("ok", "low")) continue
            val id = f["id"] as String
            val fam = family(f["material"] as String?)
            val reasons = mutableListOf<String>()
            val warnings = mutableListOf<String>()
            val (ok, pw) = printerCheck(f, fam, printer)
            if (!ok) { excluded.getOrPut(pw[0]) { mutableListOf() } += id; continue }
            warnings += pw
            var score = 0.0
            if (purpose != null) {
                var (m, note) = if (fam != null) (purpose.materials[fam] ?: (1 to null)) else (1 to null)
                if (fam == null) note = "onbekend materiaal"
                if (m == 0) { excluded.getOrPut("$fam: $note") { mutableListOf() } += id; continue }
                if (fam in NEEDS_ENCLOSURE && printer["enclosed"] != true) m = maxOf(1, m - 1)
                score += m.toDouble() / 3 * 60
                if (note != null) reasons += if (fam != null) "$fam: $note" else note
                var rank: Double? = null
                if (purpose.color == "cheap" && id in pricePerKg && prices.size > 1) {
                    rank = prices.indexOf(pricePerKg[id]!!).toDouble() / (prices.size - 1)
                }
                val (pc, why) = purposeColor(purpose.color, f, rank)
                score += pc * 15
                if (why != null) reasons += why
            }
            if (colorHex != null) {
                val hexes = listOf(f["color_hex"] as String) + ((f["extra_colors"] as List<String>?) ?: emptyList())
                val rs = hexes.maxOf { relationScore(colorHex, it, relation) }
                if (purpose == null && rs < 0.15) continue
                score += rs * (if (purpose != null) 25 else 85)
                if (rs >= 0.75) reasons += when (relation) {
                    "zelfde" -> "kleur komt overeen"; "harmonie" -> "kleur past erbij"; "complementair" -> "complementaire kleur"
                    "contrast" -> "duidelijk contrast"; else -> "neutrale kleur die erbij past"
                }
            } else if (purpose == null) score += 40
            if (grams != null && remaining < grams && state in listOf("ok", "low")) {
                score -= 25
                warnings += "te weinig: nog $remaining g, nodig $grams g"
            } else if (state in listOf("ok", "low")) {
                score += if (purpose != null || colorHex != null) 15 else 0
            } else warnings += "niet op voorraad"
            val s = floor(score + 0.5).toLong().coerceIn(0L, 100L)
            out += linkedMapOf(
                "id" to id, "name" to "${f["brand"]} ${f["material"]} ${f["color_name"]}", "brand" to f["brand"],
                "material" to f["material"], "family" to fam, "color_name" to f["color_name"], "color_hex" to f["color_hex"],
                "finish" to f["finish"], "stock" to state, "remaining" to remaining,
                "score" to s, "fit" to (if (s >= 70) "goed" else if (s >= 45) "redelijk" else "matig"),
                "reasons" to reasons, "warnings" to warnings,
            )
        }
        val sorted = out.sortedWith(compareBy({ -(it["score"] as Long) }, { it["id"] as String }))
        return linkedMapOf(
            "purpose" to purposeId, "purpose_label" to purpose?.label, "tips" to (purpose?.tips ?: emptyList()),
            "color" to colorHex?.let { linkedMapOf("hex" to it, "relation" to relation, "targets" to targets(it, relation)) },
            "printer" to printer, "items" to sorted.take(limit), "total" to sorted.size.toLong(),
            "excluded" to excluded.map { (r, ids) -> linkedMapOf("reason" to r, "ids" to ids.sorted()) },
        )
    }

    fun purposes(): List<Map<String, Any?>> = PURPOSES.map { (k, v) -> linkedMapOf("id" to k, "label" to v.label) }
}
