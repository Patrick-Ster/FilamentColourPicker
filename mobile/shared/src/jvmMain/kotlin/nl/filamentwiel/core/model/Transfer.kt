package nl.filamentwiel.core.model

import nl.filamentwiel.core.Py
import nl.filamentwiel.core.api.ErrorItem
import nl.filamentwiel.core.api.JSON
import nl.filamentwiel.core.api.Model
import nl.filamentwiel.core.api.ValidationException
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.Charset
import java.nio.charset.CodingErrorAction
import java.time.LocalDate

/** Port van app/transfer.py: import en export (JSON en CSV). */
object Transfer {
    val FIELDS = listOf(
        "id", "brand", "material", "color_name", "color_hex", "extra_colors", "finish", "slicer_profile",
        "nozzle_temp_first", "nozzle_temp", "bed_temp", "flow_ratio", "pressure_advance",
        "retraction_length", "retraction_speed", "max_volumetric_speed", "dry_temp", "dry_hours",
        "calibrated_at", "notes", "archived",
    )
    val NUMBER_FIELDS = setOf("nozzle_temp_first", "nozzle_temp", "bed_temp", "flow_ratio", "pressure_advance",
        "retraction_length", "retraction_speed", "max_volumetric_speed", "dry_temp", "dry_hours")
    val KNOWN_READONLY = setOf("photo", "calibrated", "stock", "created_at", "updated_at")
    const val SPOOLS_KEY = "spools"
    const val TAGS_KEY = "tags"
    const val VARIANTS_KEY = "variants"
    const val MAX_TAGS = 20
    const val MAX_SPOOLS = 50
    const val MAX_IMPORT_BYTES = 5 * 1024 * 1024
    const val MAX_ROWS = 2000

    val FIELD_LABELS = mapOf(
        "id" to "ID", "brand" to "merk", "material" to "materiaal", "color_name" to "kleurnaam", "color_hex" to "kleur",
        "extra_colors" to "extra kleuren", "finish" to "afwerking", "slicer_profile" to "slicerprofiel",
        "nozzle_temp_first" to "nozzle 1e laag", "nozzle_temp" to "nozzle", "bed_temp" to "bed",
        "flow_ratio" to "flow ratio", "pressure_advance" to "pressure advance",
        "retraction_length" to "retractielengte", "retraction_speed" to "retractiesnelheid",
        "max_volumetric_speed" to "max volumetric speed", "dry_temp" to "droogtemperatuur",
        "dry_hours" to "droogduur", "calibrated_at" to "kalibratiedatum", "notes" to "notities",
        "archived" to "gearchiveerd", "spools" to "voorraad", "tags" to "NFC-tags", "variants" to "nozzles",
    )
    val SPOOL_LABELS = mapOf(
        "net_weight" to "netto gewicht", "tare_weight" to "gewicht lege spool", "remaining" to "restant",
        "status" to "status", "weighed_at" to "gewogen op", "opened_at" to "geopend op", "dried_at" to "gedroogd op",
        "notes" to "notities",
    )

    class ImportError(message: String) : Exception(message)

    // ---------- export ----------
    fun exportJson(filaments: List<Map<String, Any?>>, nowIso: String): String {
        val keys = FIELDS + listOf("photo", "created_at", "updated_at")
        val rows = filaments.map { f ->
            val row = LinkedHashMap<String, Any?>()
            for (k in keys) row[k] = f[k]
            if (SPOOLS_KEY in f) row[SPOOLS_KEY] = f[SPOOLS_KEY]
            if (TAGS_KEY in f) row[TAGS_KEY] = f[TAGS_KEY]
            @Suppress("UNCHECKED_CAST")
            val v = f[VARIANTS_KEY] as Map<String, Map<String, Any?>>?
            if (!v.isNullOrEmpty()) row[VARIANTS_KEY] = v.map { (n, vals) -> LinkedHashMap<String, Any?>().apply { put("nozzle", n); putAll(vals) } }
            row
        }
        return PyJson.dumps(linkedMapOf("version" to 1L, "exported_at" to nowIso, "filaments" to rows), ensureAscii = false, indent = 2)
    }

    private fun exportValue(key: String, value: Any?): String = when {
        value == null -> ""
        key == "extra_colors" -> (value as List<*>).joinToString(";")
        key == "archived" -> if (value == true) "1" else "0"
        else -> Py.str(value)
    }

    fun csvLine(cells: List<String>, delimiter: Char = ','): String = cells.joinToString(delimiter.toString()) { c ->
        if (c.any { it == delimiter || it == '"' || it == '\n' || it == '\r' }) "\"" + c.replace("\"", "\"\"") + "\"" else c
    } + "\r\n"

    fun exportCsv(filaments: List<Map<String, Any?>>): String {
        val sb = StringBuilder("﻿")
        sb.append(csvLine(FIELDS))
        for (f in filaments) sb.append(csvLine(FIELDS.map { exportValue(it, f[it]) }))
        return sb.toString()
    }

    private val STOCK_STATE_NL = mapOf("empty" to "op", "low" to "bijna op", "ok" to "op voorraad", "unknown" to "")
    private fun euro(v: Any?) = if (v == null) "" else Py.f2((v as Number).toDouble())

    /** `filaments`: uitvoer van Filaments.out (met stock). */
    fun stockCsv(filaments: List<Map<String, Any?>>, prices: Map<String, Map<String, Any?>>): String {
        val sb = StringBuilder("﻿")
        sb.append(csvLine(listOf("id", "merk", "materiaal", "kleur", "status", "spools", "restant_g",
            "waarde_eur", "laatste_prijs_eur", "prijs_per_kg_eur", "winkel")))
        for (f in filaments) {
            @Suppress("UNCHECKED_CAST") val st = f["stock"] as Map<String, Any?>
            val p = prices[f["id"]] ?: emptyMap()
            sb.append(csvLine(listOf(f["id"] as String, f["brand"] as String, f["material"] as String, f["color_name"] as String,
                STOCK_STATE_NL[st["state"]] ?: "", Py.str(st["spools"]), Py.str(st["remaining"]), euro(st["value"]),
                euro(p["price"]), euro(p["price_per_kg"]), (p["shop"] as String?) ?: "")))
        }
        return sb.toString()
    }

    // ---------- import: bestand lezen ----------
    private fun strictDecode(data: ByteArray, cs: Charset): String? = try {
        cs.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(data)).toString()
    } catch (e: CharacterCodingException) { null }

    fun decode(data: ByteArray): String {
        strictDecode(data, Charsets.UTF_8)?.let { return it.removePrefix("﻿") }
        strictDecode(data, Charset.forName("windows-1252"))?.let { return it }
        throw ImportError("Kan het bestand niet lezen (geen UTF-8 of Windows-tekst)")
    }

    class Parsed(val rows: List<Map<String, Any?>>, val columns: List<String>, val format: String)

    /** str.strip() van Python: ook \x1c-\x1f en unicode-witruimte. */
    private fun pyStrip(s: String) = s.trim { it.isWhitespace() || it.code in 0x1c..0x1f }

    fun parse(data: ByteArray, filename: String): Parsed {
        if (data.size > MAX_IMPORT_BYTES) throw ImportError("Bestand is groter dan 5 MB")
        val text = pyStrip(decode(data))
        if (text.isEmpty()) throw ImportError("Het bestand is leeg")
        val rows: List<Map<String, Any?>>
        val columns: List<String>
        val fmt: String
        if (filename.lowercase().endsWith(".json") || text[0] in "[{") {
            val doc = try { Model.plain(JSON.parseToJsonElement(text)) } catch (e: Exception) {
                val offset = Regex("offset (\\d+)").find(e.message ?: "")?.groupValues?.get(1)?.toIntOrNull()
                val line = if (offset != null) text.take(offset).count { it == '\n' } + 1 else 1
                throw ImportError("Ongeldige JSON (regel $line): ${jsonReason(e.message)}")
            }
            val list = if (doc is Map<*, *>) doc["filaments"] else doc
            if (list !is List<*> || !list.all { it is Map<*, *> }) throw ImportError("JSON moet een lijst met filamenten zijn, of {\"filaments\": [...]}")
            @Suppress("UNCHECKED_CAST")
            rows = list as List<Map<String, Any?>>
            columns = LinkedHashSet<String>().apply { for (r in rows) addAll(r.keys) }.toList()
            fmt = "json"
        } else {
            val firstLine = text.lines()[0]
            val delimiter = listOf(',', '\t', ';').firstOrNull { it in firstLine } ?: ','
            val records = readCsv(text, delimiter)
            if (records.isEmpty() || records[0].isEmpty()) throw ImportError("Geen kolomnamen gevonden in de eerste regel")
            columns = records[0].map { pyStrip(it).lowercase() }
            val out = mutableListOf<Map<String, Any?>>()
            for (rec in records.drop(1)) {
                if (rec.isEmpty()) continue
                val r = LinkedHashMap<String, Any?>()
                for ((i, c) in columns.withIndex()) r[c] = rec.getOrNull(i)
                if (r.values.any { pyStrip((it as String?) ?: "").isNotEmpty() }) out += r
            }
            rows = out
            fmt = "csv"
        }
        if (rows.size > MAX_ROWS) throw ImportError("Maximaal $MAX_ROWS regels per import")
        return Parsed(rows, columns, fmt)
    }

    private fun jsonReason(msg: String?): String {
        val m = msg ?: return "Expecting value"
        return when {
            "Expected end of the input" in m || "Unexpected JSON token" in m && "EOF" in m -> "Extra data"
            "Expected quotation mark" in m || "property name" in m -> "Expecting property name enclosed in double quotes"
            "Expected ','" in m || "Expected ',' or" in m -> "Expecting ',' delimiter"
            else -> "Expecting value"
        }
    }

    /** csv.reader (excel-dialect) van Python, met een vrij scheidingsteken. Lege regels geven een lege lijst. */
    fun readCsv(text: String, delimiter: Char): List<List<String>> {
        val out = mutableListOf<List<String>>()
        var row = mutableListOf<String>()
        val field = StringBuilder()
        // 0 begin regel, 1 begin veld, 2 in veld, 3 tussen aanhalingstekens, 4 aanhalingsteken binnen aanhalingstekens
        var state = 0
        var i = 0
        fun endField() { row += field.toString(); field.clear() }
        fun endRecord() { out += row; row = mutableListOf(); state = 0 }
        while (i < text.length) {
            val c = text[i]
            val eol = c == '\n' || c == '\r'
            if (eol && c == '\r' && i + 1 < text.length && text[i + 1] == '\n' && state != 3) i++
            when (state) {
                0 -> if (eol) out += emptyList<String>() else { state = 1; continue }
                1 -> when {
                    eol -> { endField(); endRecord() }
                    c == '"' -> state = 3
                    c == delimiter -> endField()
                    else -> { field.append(c); state = 2 }
                }
                2 -> when {
                    eol -> { endField(); endRecord() }
                    c == delimiter -> { endField(); state = 1 }
                    else -> field.append(c)
                }
                3 -> if (c == '"') state = 4 else field.append(c)
                4 -> when {
                    c == '"' -> { field.append('"'); state = 3 }
                    c == delimiter -> { endField(); state = 1 }
                    eol -> { endField(); endRecord() }
                    else -> { field.append(c); state = 2 }
                }
            }
            i++
        }
        if (state != 0) { endField(); out += row }
        return out
    }

    // ---------- import: plannen ----------
    private fun clean(key: String, value0: Any?): Any? {
        var value = value0
        if (value is String) {
            value = pyStrip(value)
            if (value.isEmpty()) return null
            if (key in NUMBER_FIELDS && ',' in value && '.' !in value) value = value.replace(",", ".")
            if (key == "archived") {
                val low = value.lowercase()
                if (low in setOf("1", "true", "ja", "yes", "j", "y", "x")) return true
                if (low in setOf("0", "false", "nee", "no", "n", "")) return false
            }
            if (key == "finish" && value.lowercase() in setOf("normaal", "normal", "none", "-")) return null
        }
        return value
    }

    private fun comparable(values: Map<String, Any?>): MutableMap<String, Any?> {
        val v = LinkedHashMap(values)
        val ec = v["extra_colors"]
        if (ec != null && ec !is String) v["extra_colors"] = PyJson.dumps(ec)
        (v["calibrated_at"] as? LocalDate)?.let { v["calibrated_at"] = it.toString() }
        v["archived"] = if (truthy(v["archived"])) 1L else 0L
        return v
    }

    fun truthy(v: Any?): Boolean = when (v) {
        null -> false
        is Boolean -> v
        is Number -> v.toDouble() != 0.0
        is String -> v.isNotEmpty()
        is Collection<*> -> v.isNotEmpty()
        is Map<*, *> -> v.isNotEmpty()
        else -> true
    }

    private fun display(key: String, value: Any?): Any? {
        if (value == null) return null
        if (key == "extra_colors" && value is String) return (Model.plain(JSON.parseToJsonElement(value)) as List<*>).joinToString(", ")
        if (key == "archived") return if (truthy(value)) "ja" else "nee"
        return value
    }

    private fun planTags(value: Any?, where: String): Pair<List<String>?, List<String>> {
        if (value == null) return emptyList<String>() to emptyList()
        if (value !is List<*> || value.size > MAX_TAGS) return null to listOf("$where: tags moet een lijst met maximaal $MAX_TAGS ID's zijn")
        val out = sortedSetOf<String>()
        for (v in value) {
            try { out += Tags.normalizeUid(v) } catch (e: Tags.BadUid) { return null to listOf("$where: ongeldig tag-ID ${Py.reprAny(v)}") }
        }
        return out.toList() to emptyList()
    }

    private fun planVariants(value0: Any?): Pair<Map<String, Map<String, Any?>>?, List<String>> {
        if (value0 == null) return emptyMap<String, Map<String, Any?>>() to emptyList()
        var value = value0
        if (value is Map<*, *>) value = value.map { (k, v) -> LinkedHashMap<String, Any?>().apply { put("nozzle", k); (v as? Map<*, *>)?.forEach { (a, b) -> put(a.toString(), b) } } }
        if (value !is List<*> || !value.all { it is Map<*, *> } || value.size > Variants.MAX_VARIANTS) {
            return null to listOf("nozzles: lijst met maximaal ${Variants.MAX_VARIANTS} nozzles")
        }
        val out = LinkedHashMap<String, Map<String, Any?>>()
        val errors = mutableListOf<String>()
        for ((n0, item) in value.withIndex()) {
            val m = item as Map<*, *>
            val model = try { Variants.IMPORT.validatePlain(m) } catch (e: ValidationException) {
                val label = if (m.containsKey("nozzle")) Py.str(m["nozzle"]) else (n0 + 1).toString()
                errors += e.errors.map { "nozzle $label: ${errorText(it)}" }
                continue
            }
            val nozzle = model["nozzle"] as String
            if (nozzle in out) { errors += "nozzle $nozzle staat dubbel"; continue }
            out[nozzle] = Variants.toRow(model).filterValues { it != null }
        }
        return if (errors.isNotEmpty()) null to errors else out to emptyList()
    }

    private fun variantsText(v: Map<String, Map<String, Any?>>) = v.entries.joinToString(", ") { "${it.key} (${it.value.size} waarden)" }.ifEmpty { "—" }

    private fun planSpools(value: Any?, today: LocalDate): Pair<List<Map<String, Any?>>?, List<String>> {
        if (value == null) return emptyList<Map<String, Any?>>() to emptyList()
        if (value !is List<*> || !value.all { it is Map<*, *> }) return null to listOf("voorraad: moet een lijst met spools zijn")
        if (value.size > MAX_SPOOLS) return null to listOf("voorraad: maximaal $MAX_SPOOLS spools")
        val out = mutableListOf<Map<String, Any?>>()
        val errors = mutableListOf<String>()
        for ((i, raw) in value.withIndex()) {
            val n = i + 1
            val item = LinkedHashMap<String, Any?>(); (raw as Map<*, *>).forEach { (k, v) -> item[k.toString()] = v }
            var tagList: List<String>? = null
            if (TAGS_KEY in item) {
                val (t, te) = planTags(item.remove(TAGS_KEY), "spool $n")
                if (te.isNotEmpty()) { errors += te; continue }
                tagList = t
            }
            val model = try { Spools.IMPORT.validatePlain(item) } catch (e: ValidationException) {
                errors += e.errors.map { "spool $n: ${errorText(it, SPOOL_LABELS)}" }; continue
            }
            val values = Spools.normalize(model, null, today)
            values["weighed_at"] = model["weighed_at"]
            val row = LinkedHashMap<String, Any?>()
            for (k in Spools.FIELDS) row[k] = values[k]
            if (tagList != null) row[TAGS_KEY] = tagList
            out += row
        }
        return if (errors.isNotEmpty()) null to errors else out to emptyList()
    }

    /** Wat er per regel zou gebeuren. `existing`: id → databaserij. */
    fun plan(
        rows: List<Map<String, Any?>>, columns: List<String>, existing: Map<String, Map<String, Any?>>, firstFree: Int, firstLine: Int,
        existingSpools: Map<String, List<Map<String, Any?>>>, existingTags: Map<String, List<String>>,
        existingVariants: Map<String, Map<String, Map<String, Any?>>>, today: LocalDate,
    ): LinkedHashMap<String, Any?> {
        val known = columns.filter { it in FIELDS }
        val ignored = columns.filter { it !in FIELDS && it !in KNOWN_READONLY && it !in setOf(SPOOLS_KEY, TAGS_KEY, VARIANTS_KEY) }
        val warnings = mutableListOf<String>()
        if (ignored.isNotEmpty()) warnings += "Onbekende kolommen genegeerd: " + ignored.joinToString(", ")
        val missingRequired = listOf("brand", "material", "color_name", "color_hex").filter { it !in columns }
        if (missingRequired.isNotEmpty()) warnings += "Kolommen ontbreken: " + missingRequired.joinToString(", ") +
            ". Nieuwe filamenten hebben die nodig; bestaande houden hun huidige waarde."

        val results = mutableListOf<LinkedHashMap<String, Any?>>()
        val seen = LinkedHashMap<String, Int>()
        var nextNumber = firstFree
        for ((i, raw) in rows.withIndex()) {
            val line = i + firstLine
            val data = LinkedHashMap<String, Any?>()
            for (k in known) if (raw.containsKey(k)) data[k] = clean(k, raw[k])
            val result = linkedMapOf<String, Any?>("line" to line.toLong(), "id" to null, "action" to null, "changes" to mutableListOf<Any?>(), "errors" to listOf<String>())
            val rawId = data["id"]
            val fid: String
            if (rawId == null || rawId == "") {
                while (Ids.format(nextNumber) in existing || Ids.format(nextNumber) in seen) nextNumber++
                if (nextNumber > 999) {
                    result["action"] = "error"; result["errors"] = listOf("Geen vrij ID meer (max F999)")
                    results += result; continue
                }
                fid = Ids.format(nextNumber)
                result["id_assigned"] = true
            } else {
                val f = Ids.normalize(Py.str(rawId))
                if (f == null) {
                    result["id"] = Py.str(rawId); result["action"] = "error"; result["errors"] = listOf("Ongeldig ID ${Py.reprAny(rawId)}, gebruik F###")
                    results += result; continue
                }
                fid = f
            }
            result["id"] = fid
            if (fid in seen) {
                result["action"] = "error"; result["errors"] = listOf("ID $fid staat dubbel in het bestand (ook op regel ${seen[fid]})")
                results += result; continue
            }
            seen[fid] = line

            val current = existing[fid]
            val merged = LinkedHashMap<String, Any?>()
            if (current != null) {
                for (k in FIELDS) if (k != "id") merged[k] = current[k]
                (merged["extra_colors"] as String?)?.takeIf { it.isNotEmpty() }?.let { merged["extra_colors"] = Model.plain(JSON.parseToJsonElement(it)) }
                merged["archived"] = truthy(merged["archived"])
                if ("slicer_profile" !in data && current["slicer_profile"] == Filaments.defaultProfile(fid, current["brand"] as String?,
                        current["material"] as String?, current["color_name"] as String?)) merged["slicer_profile"] = null
            }
            for ((k, v) in data) if (k != "id") merged[k] = v
            merged["id"] = fid

            var newSpools: List<Map<String, Any?>>? = null
            var extraErrors = listOf<String>()
            var rawSpools: List<Map<*, *>> = emptyList()
            if (SPOOLS_KEY in raw) {
                val (s, e) = planSpools(raw[SPOOLS_KEY], today)
                newSpools = s; extraErrors = e
                rawSpools = (raw[SPOOLS_KEY] as? List<*>)?.filterIsInstance<Map<*, *>>() ?: emptyList()
            }
            var newTags: List<String>? = null
            if (TAGS_KEY in raw) { val (t, e) = planTags(raw[TAGS_KEY], "filament"); newTags = t; extraErrors = extraErrors + e }
            var newVariants: Map<String, Map<String, Any?>>? = null
            if (VARIANTS_KEY in raw) { val (v, e) = planVariants(raw[VARIANTS_KEY]); newVariants = v; extraErrors = extraErrors + e }

            val model: MutableMap<String, Any?>
            try {
                model = Filaments.IN.validatePlain(merged)
                if (extraErrors.isNotEmpty()) throw ValidationException(emptyList())
            } catch (e: ValidationException) {
                result["action"] = "error"; result["errors"] = e.errors.map { errorText(it) } + extraErrors
                if (result.remove("id_assigned") == true) { result["id"] = null; seen.remove(fid) }
                results += result; continue
            }
            if (result["id_assigned"] == true) nextNumber++
            val values = LinkedHashMap(model)
            values["id"] = fid
            if ((values["slicer_profile"] as String?).isNullOrEmpty()) {
                values["slicer_profile"] = Filaments.defaultProfile(fid, values["brand"] as String?, values["material"] as String?, values["color_name"] as String?)
            }
            val newCmp = comparable(values)
            result["values"] = values
            @Suppress("UNCHECKED_CAST") val changes = result["changes"] as MutableList<Any?>
            if (current == null) result["action"] = "new"
            else {
                val oldCmp = comparable(FIELDS.associateWith { current[it] })
                for (k in FIELDS) if (k != "id" && !pyEq(oldCmp[k], newCmp[k])) {
                    changes += linkedMapOf("field" to k, "label" to FIELD_LABELS[k], "old" to display(k, oldCmp[k]), "new" to display(k, newCmp[k]))
                }
                result["action"] = if (changes.isNotEmpty()) "changed" else "unchanged"
            }
            if (newSpools != null) {
                var oldSpools = existingSpools[fid] ?: emptyList()
                if (newSpools.none { TAGS_KEY in it }) oldSpools = oldSpools.map { sp -> sp.filterKeys { it != TAGS_KEY } }
                var newCmpSp = newSpools; var oldCmpSp = oldSpools
                if (rawSpools.none { sp -> Spools.PRICE_FIELDS.any { sp.containsKey(it) } }) {
                    val strip = { l: List<Map<String, Any?>> -> l.map { sp -> sp.filterKeys { it !in Spools.PRICE_FIELDS } } }
                    newCmpSp = strip(newSpools); oldCmpSp = strip(oldSpools)
                }
                if (!pyEq(newCmpSp, oldCmpSp)) {
                    result["spools"] = newSpools
                    if (current != null) {
                        result["action"] = "changed"
                        changes += linkedMapOf("field" to SPOOLS_KEY, "label" to FIELD_LABELS[SPOOLS_KEY], "old" to Spools.summary(oldSpools), "new" to Spools.summary(newSpools))
                    }
                } else if (current == null) result["spools"] = newSpools
            }
            if (newTags != null) {
                val oldTags = existingTags[fid] ?: emptyList()
                if (newTags != oldTags || current == null) {
                    result["tags"] = newTags
                    if (current != null) {
                        result["action"] = "changed"
                        changes += linkedMapOf("field" to TAGS_KEY, "label" to FIELD_LABELS[TAGS_KEY],
                            "old" to oldTags.joinToString(", ").ifEmpty { "—" }, "new" to newTags.joinToString(", ").ifEmpty { "—" })
                    }
                }
            }
            if (newVariants != null) {
                val oldVariants = existingVariants[fid] ?: emptyMap()
                val differ = !pyEq(newVariants, oldVariants)
                if (differ || current == null) {
                    result["variants"] = newVariants
                    if (current != null && differ) {
                        result["action"] = "changed"
                        changes += linkedMapOf("field" to VARIANTS_KEY, "label" to FIELD_LABELS[VARIANTS_KEY], "old" to variantsText(oldVariants), "new" to variantsText(newVariants))
                    }
                }
            }
            result["name"] = "${values["brand"]} ${values["material"]} ${values["color_name"]}"
            results += result
        }
        val counts = LinkedHashMap<String, Any?>()
        for (a in listOf("new", "changed", "unchanged", "error")) counts[a] = results.count { it["action"] == a }.toLong()
        return linkedMapOf("counts" to counts, "warnings" to warnings, "rows" to results)
    }

    fun errorText(e: ErrorItem, labels: Map<String, String>? = null): String {
        val field = e.loc.firstOrNull()?.toString() ?: ""
        val label = (labels ?: FIELD_LABELS)[field] ?: field
        val ctx = e.ctx ?: emptyMap()
        val msg = when {
            e.type in setOf("missing", "string_too_short") || (e.type == "string_type" && e.input == null) -> "ontbreekt"
            e.type == "greater_than_equal" -> "moet minimaal ${nl(ctx["ge"])} zijn"
            e.type == "less_than_equal" -> "mag maximaal ${nl(ctx["le"])} zijn"
            e.type in setOf("int_parsing", "int_from_float") -> "moet een geheel getal zijn"
            e.type == "float_parsing" -> "moet een getal zijn"
            e.type in setOf("date_parsing", "date_from_datetime_parsing") -> "is geen geldige datum (JJJJ-MM-DD)"
            e.type == "literal_error" && field == "status" -> "onbekende waarde (sealed, open of empty)"
            e.type == "literal_error" -> "onbekende waarde (matte, silk, transparent, glitter, multicolor of leeg)"
            e.type == "bool_parsing" -> "moet 0/1, ja/nee of true/false zijn"
            else -> e.msg.ifEmpty { "ongeldig" }.replace("Value error, ", "")
        }
        return if (label.isNotEmpty()) "$label: $msg" else msg
    }

    private fun nl(n: Any?) = Py.str(n).replace(".", ",")
}
