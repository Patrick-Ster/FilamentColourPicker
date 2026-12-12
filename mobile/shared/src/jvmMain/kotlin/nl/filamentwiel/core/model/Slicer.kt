package nl.filamentwiel.core.model

import java.io.ByteArrayOutputStream
import java.math.BigDecimal
import java.math.RoundingMode
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** Port van app/slicer.py: filamentprofielen voor OrcaSlicer, Bambu Studio en Anycubic Slicer Next. */
object Slicer {
    val SLICERS = linkedMapOf("orca" to "OrcaSlicer", "bambu" to "Bambu Studio", "anycubic" to "Anycubic Slicer Next")
    private val BASES = setOf("PLA", "PLA Silk", "PLA-CF", "PETG", "PETG-CF", "ABS", "ASA", "TPU", "PA", "PA-CF", "PC", "PVA", "HIPS")

    fun baseProfile(slicer: String, base0: String): String {
        val orca = slicer == "orca"
        val base = if (base0 in BASES) base0 else "PLA"
        return if (orca) "Generic $base @System" else "Generic $base"
    }

    private fun s(v: Any): List<String> = listOf(if (v is Double) {
        BigDecimal(v).setScale(4, RoundingMode.HALF_EVEN).toPlainString().trimEnd('0').trimEnd('.')
    } else v.toString())

    private fun num(v: Any?): Double = (v as Number).toDouble()
    private fun int(v: Any?): Long = (v as Number).toLong()

    private fun defaultName(f: Map<String, Any?>) = "${f["id"]} ${f["brand"]} ${f["material"]} ${f["color_name"]}"

    fun profile(f: Map<String, Any?>, slicer: String = "orca"): LinkedHashMap<String, Any?> {
        val (ftype, base) = SlicerTypes.materialType(f["material"] as String?)
        val name = (f["slicer_profile"] as String?)?.ifEmpty { null } ?: defaultName(f)
        val p = linkedMapOf<String, Any?>(
            "type" to "filament", "name" to name, "from" to "User", "instantiation" to "true",
            "inherits" to baseProfile(slicer, base), "filament_settings_id" to listOf(name),
            "filament_vendor" to listOf((f["brand"] as String?)?.ifEmpty { null } ?: "Generic"),
            "filament_type" to listOf(ftype),
            "filament_colour" to listOf(((f["color_hex"] as String?)?.ifEmpty { null } ?: "#FFFFFF").uppercase()),
            "compatible_printers" to emptyList<String>(),
        )
        val nozzle = f["nozzle_temp"]; val first = f["nozzle_temp_first"]
        if (nozzle != null) p["nozzle_temperature"] = s(int(nozzle))
        if (first != null || nozzle != null) p["nozzle_temperature_initial_layer"] = s(int(first ?: nozzle))
        f["bed_temp"]?.let { bed ->
            for (plate in listOf("hot_plate_temp", "textured_plate_temp", "eng_plate_temp", "cool_plate_temp")) {
                if (plate == "cool_plate_temp" && ftype !in setOf("PLA", "PLA-CF", "TPU", "PVA")) continue
                p[plate] = s(int(bed)); p["${plate}_initial_layer"] = s(int(bed))
            }
        }
        f["flow_ratio"]?.let { p["filament_flow_ratio"] = s(num(it)) }
        f["pressure_advance"]?.let { p["enable_pressure_advance"] = listOf("1"); p["pressure_advance"] = s(num(it)) }
        f["retraction_length"]?.let { p["filament_retraction_length"] = s(num(it)) }
        f["retraction_speed"]?.let { p["filament_retraction_speed"] = s(num(it)) }
        f["max_volumetric_speed"]?.let { p["filament_max_volumetric_speed"] = s(num(it)) }
        val notes = mutableListOf("Filament-wiel ${f["id"]}")
        (f["_nozzle"] as String?)?.takeIf { it.isNotEmpty() }?.let {
            notes += "nozzle $it" + if (f["_nozzle_own"] == true) "" else " (waarden van de standaardnozzle)"
        }
        (f["calibrated_at"] as String?)?.takeIf { it.isNotEmpty() }?.let { notes += "gekalibreerd $it" }
        f["notes"]?.toString()?.takeIf { it.isNotEmpty() }?.let { notes += it }
        p["filament_notes"] = listOf(notes.joinToString(" · "))
        return p
    }

    fun forNozzle(f: Map<String, Any?>, nozzle: String?, defaultNozzle: String): Map<String, Any?> {
        if (nozzle.isNullOrEmpty() || nozzle == defaultNozzle) return f
        @Suppress("UNCHECKED_CAST")
        val variant = ((f["variants"] as Map<String, Any?>?)?.get(nozzle) as Map<String, Any?>?) ?: emptyMap()
        val base = (f["slicer_profile"] as String?)?.ifEmpty { null } ?: defaultName(f)
        return LinkedHashMap(f).apply { putAll(variant); put("slicer_profile", "$base $nozzle"); put("_nozzle", nozzle); put("_nozzle_own", variant.isNotEmpty()) }
    }

    fun fileName(f: Map<String, Any?>): String {
        val name = (f["slicer_profile"] as String?)?.ifEmpty { null } ?: f["id"] as String
        val safe = Regex("""[\\/:*?"<>|\x00-\x1f]+""").replace(name, "_").trim(' ', '.').ifEmpty { f["id"] as String }
        return "$safe.json"
    }

    fun dumps(p: Map<String, Any?>): String = PyJson.dumps(p, ensureAscii = false, indent = 4)

    fun bundle(filaments: List<Map<String, Any?>>, slicer: String = "orca"): ByteArray {
        val buf = ByteArrayOutputStream()
        val used = mutableSetOf<String>()
        ZipOutputStream(buf).use { z ->
            for (f in filaments) {
                var name = fileName(f)
                if (name.lowercase() in used) name = "${f["id"]} $name"
                used += name.lowercase()
                z.putNextEntry(ZipEntry(name))
                z.write(dumps(profile(f, slicer)).toByteArray())
                z.closeEntry()
            }
        }
        return buf.toByteArray()
    }
}
