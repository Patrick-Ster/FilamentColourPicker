package nl.filamentwiel.core.model

import nl.filamentwiel.core.Py
import nl.filamentwiel.core.api.Field
import nl.filamentwiel.core.api.Kind
import nl.filamentwiel.core.api.Model
import nl.filamentwiel.core.api.ValueErr
import nl.filamentwiel.core.db.Row
import java.time.LocalDate

/** Port van app/models.py: invoer (FilamentIn) en uitvoer (Filament) van filamenten. */
object Filaments {
    val COLUMNS = listOf(
        "id", "brand", "material", "color_name", "color_hex", "extra_colors", "finish",
        "slicer_profile", "nozzle_temp_first", "nozzle_temp", "bed_temp", "flow_ratio",
        "pressure_advance", "retraction_length", "retraction_speed", "max_volumetric_speed",
        "dry_temp", "dry_hours", "calibrated_at", "notes", "photo", "archived",
        "created_at", "updated_at",
    )
    val FINISHES = listOf("matte", "silk", "transparent", "glitter", "multicolor")
    val CALIBRATION_FIELDS = listOf("flow_ratio", "pressure_advance")
    val INT_FIELDS = setOf("nozzle_temp_first", "nozzle_temp", "bed_temp", "dry_temp")
    val FLOAT_FIELDS = setOf("flow_ratio", "pressure_advance", "retraction_length", "retraction_speed", "max_volumetric_speed", "dry_hours")

    fun defaultProfile(fid: String?, brand: String?, material: String?, colorName: String?): String =
        listOf(fid, brand, material, colorName).filter { !it.isNullOrEmpty() }.joinToString(" ")

    private val SPLIT = Regex("""[;,\s]+""")

    fun parseExtra(v: Any?): Any? {
        if (v is String) {
            val s = v.trim()
            if (s.isEmpty()) return null
            if (s.startsWith("[")) return try {
                nl.filamentwiel.core.api.Model.plain(nl.filamentwiel.core.api.JSON.parseToJsonElement(s))
            } catch (e: Exception) { throw ValueErr("Expecting value: line 1 column 1 (char 0)") }
            return SPLIT.split(s).filter { it.isNotEmpty() }
        }
        return v
    }

    val IN = Model(
        forbidExtra = true, strip = true,
        before = { Model.blankToNull(it) },
        fields = listOf(
            Field("id", Kind.STR, check = { v -> (v as String?)?.let { Ids.normalize(it) ?: throw ValueErr("ID moet de vorm F### hebben, bv. F012") } }),
            Field("brand", Kind.STR, required = true, nullable = false, minLength = 1, maxLength = 100),
            Field("material", Kind.STR, required = true, nullable = false, minLength = 1, maxLength = 50),
            Field("color_name", Kind.STR, required = true, nullable = false, minLength = 1, maxLength = 100),
            Field("color_hex", Kind.STR, required = true, nullable = false,
                check = { v -> try { Colors.normalizeHex(v as String) } catch (e: Colors.InvalidHex) { throw ValueErr("Ongeldige hexkleur, gebruik #RRGGBB") } }),
            Field("extra_colors", Kind.STR_LIST, before = ::parseExtra, check = { v ->
                val list = v as List<*>?
                if (list.isNullOrEmpty()) null
                else {
                    if (list.size > 8) throw ValueErr("Maximaal 8 extra kleuren")
                    try { list.map { Colors.normalizeHex(it as String) } } catch (e: Colors.InvalidHex) { throw ValueErr("Ongeldige hexkleur in extra_colors") }
                }
            }),
            Field("finish", Kind.STR, literal = FINISHES),
            Field("slicer_profile", Kind.STR, maxLength = 200),
            Field("nozzle_temp_first", Kind.INT, ge = 150.0, le = 350.0),
            Field("nozzle_temp", Kind.INT, ge = 150.0, le = 350.0),
            Field("bed_temp", Kind.INT, ge = 0.0, le = 120.0),
            Field("flow_ratio", Kind.FLOAT, ge = 0.80, le = 1.20),
            Field("pressure_advance", Kind.FLOAT, ge = 0.0, le = 1.0),
            Field("retraction_length", Kind.FLOAT, ge = 0.0, le = 10.0),
            Field("retraction_speed", Kind.FLOAT, ge = 0.0, le = 100.0),
            Field("max_volumetric_speed", Kind.FLOAT, ge = 0.0, le = 50.0),
            Field("dry_temp", Kind.INT, ge = 20.0, le = 120.0),
            Field("dry_hours", Kind.FLOAT, ge = 0.0, le = 96.0),
            Field("calibrated_at", Kind.DATE),
            Field("notes", Kind.STR, maxLength = 5000),
            Field("archived", Kind.BOOL, nullable = false, default = false),
        ),
        after = { d -> if (d["finish"] == "multicolor" && (d["extra_colors"] as List<*>?).isNullOrEmpty()) throw ValueErr("Multicolor heeft minstens één extra kleur nodig") },
    )

    /** _row_values: gevalideerde invoer → kolomwaarden (zonder tijden en foto). */
    fun rowValues(data: Map<String, Any?>, fid: String): MutableMap<String, Any?> {
        val d = LinkedHashMap(data)
        d["id"] = fid
        d["extra_colors"] = (d["extra_colors"] as List<*>?)?.takeIf { it.isNotEmpty() }?.let { PyJson.dumps(it) }
        d["calibrated_at"] = (d["calibrated_at"] as LocalDate?)?.toString()
        d["archived"] = if (d["archived"] == true) 1L else 0L
        if ((d["slicer_profile"] as String?).isNullOrEmpty()) {
            d["slicer_profile"] = defaultProfile(fid, d["brand"] as String?, d["material"] as String?, d["color_name"] as String?)
        }
        return d
    }

    /** Filament.from_row → uitvoer zoals de API (velden in de volgorde van het pydantic-model). */
    fun out(r: Row, stock: Map<String, Any?>?, variants: Map<String, Map<String, Any?>>?): LinkedHashMap<String, Any?> {
        val o = LinkedHashMap<String, Any?>()
        for (k in listOf("id", "brand", "material", "color_name", "color_hex")) o[k] = r.string(k)
        o["extra_colors"] = r.string("extra_colors")?.takeIf { it.isNotEmpty() }?.let { Model.plain(nl.filamentwiel.core.api.JSON.parseToJsonElement(it)) }
        o["finish"] = r.string("finish")
        o["slicer_profile"] = r.string("slicer_profile")
        for (k in listOf("nozzle_temp_first", "nozzle_temp", "bed_temp")) o[k] = r.long(k)
        for (k in listOf("flow_ratio", "pressure_advance", "retraction_length", "retraction_speed", "max_volumetric_speed")) o[k] = r.double(k)
        o["dry_temp"] = r.long("dry_temp")
        o["dry_hours"] = r.double("dry_hours")
        o["calibrated_at"] = r.string("calibrated_at")
        o["notes"] = r.string("notes")
        o["photo"] = r.string("photo")
        o["archived"] = r.bool("archived")
        o["calibrated"] = CALIBRATION_FIELDS.any { r[it] != null }
        o["stock"] = stock ?: Stock.empty()
        o["variants"] = variants ?: emptyMap<String, Any?>()
        o["created_at"] = r.string("created_at")
        o["updated_at"] = r.string("updated_at")
        return o
    }

    fun name(brand: Any?, material: Any?, color: Any?) = "$brand $material $color"
}

/** Samenvatting van de voorraad per filament (spools.Stock). */
object Stock {
    fun of(state: String = "unknown", spools: Long = 0, remaining: Long = 0, dry: Long = 0, value: Double? = null) =
        linkedMapOf<String, Any?>("state" to state, "spools" to spools, "remaining" to remaining, "dry" to dry, "value" to value,
            "days_left" to null, "per_week" to null)

    fun empty() = of()
}

/** Port van app/drying.py. */
object Drying {
    val DEFAULT_DAYS: Map<String, Int> = linkedMapOf(
        "PA" to 7, "PA-CF" to 7, "PVA" to 7,
        "TPU" to 14, "PC" to 14,
        "PETG" to 30, "PETG-CF" to 30, "PET" to 30, "ASA" to 45, "ABS" to 45, "HIPS" to 45,
        "PLA" to 90, "PLA-CF" to 60,
    )

    fun parseDays(raw: String?): Map<String, Int> {
        val table = LinkedHashMap(DEFAULT_DAYS)
        for (part in (raw ?: "").split(',')) {
            val i = part.indexOf('=')
            if (i < 0) continue
            val key = part.substring(0, i).trim().uppercase()
            if (key.isEmpty()) continue
            val days = part.substring(i + 1).trim().toIntOrNull() ?: continue
            if (days >= 0) table[key] = days
        }
        return table
    }

    fun empty() = linkedMapOf<String, Any?>("since" to null, "days" to null, "limit" to null, "due" to false)

    fun limitFor(material: String, table: Map<String, Int>): Int? = table[SlicerTypes.materialType(material).first]?.takeIf { it != 0 }

    fun state(spool: Map<String, Any?>, material: String, table: Map<String, Int>, today: LocalDate): LinkedHashMap<String, Any?> {
        val out = linkedMapOf<String, Any?>("since" to null, "days" to null, "limit" to null, "due" to false)
        if (spool["status"] != "open") return out
        val dates = listOfNotNull(nl.filamentwiel.core.isoDate(spool["opened_at"]?.takeIf { it.toString().isNotEmpty() }),
            nl.filamentwiel.core.isoDate(spool["dried_at"]?.takeIf { it.toString().isNotEmpty() }))
        val limit = limitFor(material, table)
        out["limit"] = limit?.toLong()
        if (dates.isEmpty()) return out
        val since = dates.max()
        val days = maxOf(0L, java.time.temporal.ChronoUnit.DAYS.between(since, today))
        out["since"] = since.toString()
        out["days"] = days
        out["due"] = limit != null && days >= limit
        return out
    }
}

/** slicer.material_type (gedeeld door drogen, Bambu-suggesties en profielen). */
object SlicerTypes {
    private val TYPES = listOf(
        Triple("petg.?cf|petg.*carbon", "PETG-CF", "PETG-CF"),
        Triple("pla.?cf|pla.*carbon", "PLA-CF", "PLA-CF"),
        Triple("""pa.?cf|pa.?\d+.?cf|nylon.*carbon""", "PA-CF", "PA-CF"),
        Triple("silk", "PLA", "PLA Silk"),
        Triple("petg|pet-g", "PETG", "PETG"),
        Triple("""\bpet\b""", "PET", "PETG"),
        Triple("""\basa\b""", "ASA", "ASA"),
        Triple("""\babs\b""", "ABS", "ABS"),
        Triple("tpu|tpe|flex", "TPU", "TPU"),
        Triple("""\bpa\b|pa\d|nylon""", "PA", "PA"),
        Triple("""\bpc\b|polycarbon""", "PC", "PC"),
        Triple("pva", "PVA", "PVA"),
        Triple("hips", "HIPS", "HIPS"),
        Triple("pla", "PLA", "PLA"),
    ).map { (p, t, b) -> Triple(Regex(p), t, b) }

    fun materialType(material: String?): Pair<String, String> {
        val m = (material ?: "").lowercase()
        for ((rx, t, b) in TYPES) if (rx.containsMatchIn(m)) return t to b
        return "PLA" to "PLA"
    }
}

/** Port van app/variants.py. */
object Variants {
    val FIELDS = listOf(
        "nozzle_temp_first", "nozzle_temp", "bed_temp", "flow_ratio", "pressure_advance",
        "retraction_length", "retraction_speed", "max_volumetric_speed", "calibrated_at", "notes",
    )
    const val DEFAULT_NOZZLE = "0.4"
    const val MAX_VARIANTS = 12

    private val WS = Regex("""\s+""")
    private val MM = Regex("""\s*mm$""", RegexOption.IGNORE_CASE)
    private val OK = Regex("""[0-9A-Za-z .+\-]+""")
    private val NUM = Regex("""^(\d+(?:\.\d+)?)(.*)$""")

    fun normalizeNozzle(raw: Any?): String {
        var s = WS.replace((raw?.toString() ?: "").trim(), " ").replace(",", ".")
        s = MM.replace(s, "")
        if (s.isEmpty() || s.length > 20 || !OK.matches(s)) throw ValueErr("Nozzle: bv. 0.4, 0.6 of 0.4 HF (max 20 tekens)")
        val m = NUM.find(s)
        if (m != null) {
            var num = Py.g(m.groupValues[1].toDouble())
            if (!num.contains('.')) num = "$num.0"
            s = num + m.groupValues[2].uppercase()
        }
        return s
    }

    private fun fields(extra: List<Field> = emptyList()) = listOf(
        Field("nozzle_temp_first", Kind.INT, ge = 150.0, le = 350.0),
        Field("nozzle_temp", Kind.INT, ge = 150.0, le = 350.0),
        Field("bed_temp", Kind.INT, ge = 0.0, le = 120.0),
        Field("flow_ratio", Kind.FLOAT, ge = 0.80, le = 1.20),
        Field("pressure_advance", Kind.FLOAT, ge = 0.0, le = 1.0),
        Field("retraction_length", Kind.FLOAT, ge = 0.0, le = 10.0),
        Field("retraction_speed", Kind.FLOAT, ge = 0.0, le = 100.0),
        Field("max_volumetric_speed", Kind.FLOAT, ge = 0.0, le = 50.0),
        Field("calibrated_at", Kind.DATE),
        Field("notes", Kind.STR, maxLength = 2000),
    ) + extra

    val IN = Model(fields(), forbidExtra = true, strip = true, before = { Model.blankToNull(it) })
    val IMPORT = Model(fields(listOf(Field("nozzle", Kind.STR, required = true, nullable = false, check = { normalizeNozzle(it) }))),
        forbidExtra = true, strip = true, before = { Model.blankToNull(it) })

    fun toRow(d: Map<String, Any?>): LinkedHashMap<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        for (k in FIELDS) out[k] = d[k]
        out["calibrated_at"] = (out["calibrated_at"] as LocalDate?)?.toString()
        return out
    }

    /** filament_id → {nozzle → ingevulde waarden}. */
    fun map(db: nl.filamentwiel.core.db.Sql, fid: String? = null): Map<String, LinkedHashMap<String, LinkedHashMap<String, Any?>>> {
        val rows = if (fid != null) db.query("SELECT * FROM variants WHERE filament_id = ? ORDER BY filament_id, nozzle", fid)
        else db.query("SELECT * FROM variants ORDER BY filament_id, nozzle")
        val out = LinkedHashMap<String, LinkedHashMap<String, LinkedHashMap<String, Any?>>>()
        for (r in rows) {
            val vals = LinkedHashMap<String, Any?>()
            for (k in FIELDS) r[k]?.let { vals[k] = it }
            out.getOrPut(r.string("filament_id")!!) { LinkedHashMap() }[r.string("nozzle")!!] = vals
        }
        return out
    }
}

/** Port van app/history.py. */
object History {
    val CALIBRATION = listOf(
        "nozzle_temp_first", "nozzle_temp", "bed_temp", "flow_ratio", "pressure_advance",
        "retraction_length", "retraction_speed", "max_volumetric_speed", "calibrated_at",
    )
    val SKIP = setOf("created_at", "updated_at", "photo", "calibrated", "stock", "variants", "id")
    val KINDS = mapOf(
        "create" to "aangemaakt", "update" to "gewijzigd", "delete" to "verwijderd", "import" to "geïmporteerd",
        "variant" to "nozzle gewijzigd", "variant-delete" to "nozzle verwijderd", "restore" to "teruggezet",
    )

    private fun norm(v: Any?): Any? = when (v) {
        is LocalDate -> v.toString()
        is Boolean -> if (v) 1L else 0L
        is List<*> -> PyJson.dumps(v)
        else -> v
    }

    fun diff(old: Map<String, Any?>, new: Map<String, Any?>, fields: List<String>? = null): Pair<LinkedHashMap<String, Any?>, LinkedHashMap<String, Any?>> {
        val keys = fields ?: (old.keys + new.keys).toSortedSet().filter { it !in SKIP }
        val before = LinkedHashMap<String, Any?>()
        val after = LinkedHashMap<String, Any?>()
        for (k in keys) {
            val a = norm(old[k]); val b = norm(new[k])
            if (!pyEq(a, b)) { before[k] = a; after[k] = b }
        }
        return before to after
    }

    fun labelOf(f: Map<String, Any?>): String =
        listOf(f["id"], f["brand"], f["material"], f["color_name"]).filter { it != null && it.toString().isNotEmpty() }.joinToString(" ")

    fun record(db: nl.filamentwiel.core.db.Sql, now: String, fid: String?, label: String, kind: String,
               before: Map<String, Any?>, after: Map<String, Any?>, user: String?, nozzle: String? = null) {
        if (kind in setOf("update", "variant", "import") && before.isEmpty() && after.isEmpty()) return
        db.exec("INSERT INTO history (filament_id, label, kind, nozzle, before, after, user, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            fid, label, kind, nozzle, PyJson.dumps(before, ensureAscii = false), PyJson.dumps(after, ensureAscii = false), user, now)
    }

    fun out(r: Row): LinkedHashMap<String, Any?> {
        val before = Model.plain(nl.filamentwiel.core.api.JSON.parseToJsonElement(r.string("before")!!)) as Map<*, *>
        val after = Model.plain(nl.filamentwiel.core.api.JSON.parseToJsonElement(r.string("after")!!))
        val kind = r.string("kind")!!
        return linkedMapOf(
            "id" to r.long("id"), "filament_id" to r.string("filament_id"), "label" to r.string("label"), "kind" to kind,
            "kind_label" to (KINDS[kind] ?: kind), "nozzle" to r.string("nozzle"), "before" to before, "after" to after,
            "user" to r.string("user"), "created_at" to r.string("created_at"),
            "calibration" to (kind in setOf("update", "variant", "import", "restore") && before.keys.any { it in CALIBRATION }),
        )
    }
}
