package nl.filamentwiel.core.model

import nl.filamentwiel.core.Py
import java.nio.ByteBuffer
import java.nio.ByteOrder
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** Port van app/bambu.py: Bambu Lab-spooltags interpreteren (alleen lezen). */
object Bambu {
    private val MASTER = hex("9a759cf2c4f7caff222cb9769b41bc96")
    private val CONTEXT = "RFID-A\u0000".toByteArray()
    const val SECTORS = 16
    val BLOCKS = setOf(1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14, 16, 17)

    fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
    fun hexOf(b: ByteArray) = b.joinToString("") { "%02X".format(it.toInt() and 0xff) }

    private fun hmac(key: ByteArray, data: ByteArray): ByteArray =
        Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(key, "HmacSHA256")) }.doFinal(data)

    fun hkdf(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int): ByteArray {
        val prk = hmac(salt, ikm)
        var out = ByteArray(0); var t = ByteArray(0); var i = 1
        while (out.size < length) { t = hmac(prk, t + info + byteArrayOf(i.toByte())); out += t; i++ }
        return out.copyOf(length)
    }

    fun keys(uid: String): List<String> {
        val okm = hkdf(hex(uid), MASTER, CONTEXT, 6 * SECTORS)
        return (0 until SECTORS).map { hexOf(okm.copyOfRange(it * 6, it * 6 + 6)) }
    }

    class Info {
        var materialId: String? = null; var variantId: String? = null; var filamentType: String? = null; var detail: String? = null
        var colorHex: String? = null; var extraColors: List<String> = emptyList(); var weight: Long? = null; var diameter: Double? = null
        var dryTemp: Long? = null; var dryHours: Double? = null; var bedTemp: Long? = null; var nozzleMin: Long? = null; var nozzleMax: Long? = null
        var trayUid: String? = null; var produced: String? = null

        fun dump(): LinkedHashMap<String, Any?> = linkedMapOf(
            "material_id" to materialId, "variant_id" to variantId, "filament_type" to filamentType, "detail" to detail,
            "color_hex" to colorHex, "extra_colors" to extraColors, "weight" to weight, "diameter" to diameter,
            "dry_temp" to dryTemp, "dry_hours" to dryHours, "bed_temp" to bedTemp, "nozzle_min" to nozzleMin,
            "nozzle_max" to nozzleMax, "tray_uid" to trayUid, "produced" to produced,
        )

        fun prefill(): LinkedHashMap<String, Any?> {
            val (material, finish) = materialAndFinish(detail, filamentType)
            val nMin = nozzleMin?.takeIf { it != 0L }; val nMax = nozzleMax?.takeIf { it != 0L }
            val nozzle = if (nMin != null && nMax != null) Py.round((nMin + nMax) / 2.0 / 5) * 5 else null
            val notes = mutableListOf<String>()
            if (nMin != null && nMax != null) notes += "Tag: nozzle $nMin–$nMax °C"
            if (!materialId.isNullOrEmpty()) notes += "Bambu $materialId" + (if (!variantId.isNullOrEmpty()) " / $variantId" else "")
            val d = linkedMapOf<String, Any?>(
                "brand" to "Bambu Lab", "material" to material, "finish" to finish, "color_hex" to colorHex, "nozzle_temp" to nozzle,
                "bed_temp" to bedTemp, "dry_temp" to dryTemp, "dry_hours" to dryHours, "notes" to notes.joinToString(" · ").ifEmpty { null },
            )
            if (extraColors.isNotEmpty()) { d["finish"] = "multicolor"; d["extra_colors"] = extraColors }
            return LinkedHashMap(d.filterValues { it != null })
        }
    }

    private val FINISH_WORDS = mapOf("silk" to "silk", "matte" to "matte", "translucent" to "transparent", "transparent" to "transparent",
        "sparkle" to "glitter", "galaxy" to "glitter", "glitter" to "glitter")
    private val DROP_WORDS = setOf("basic", "hf", "tough", "plus")

    fun materialAndFinish(detail: String?, ftype: String?): Pair<String, String?> {
        val text = (detail?.ifEmpty { null } ?: ftype ?: "").trim()
        if (text.isEmpty()) return "PLA" to null
        var finish: String? = null
        var keep = mutableListOf<String>()
        for (w in text.split(Regex("\\s+"))) {
            val lw = w.lowercase()
            if (lw in FINISH_WORDS && finish == null) {
                finish = FINISH_WORDS[lw]
                if (lw == "silk") keep += w
                continue
            }
            if (lw in DROP_WORDS) continue
            keep += w
        }
        if (text.lowercase().startsWith("support for")) keep = mutableListOf(ftype?.ifEmpty { null } ?: "PLA", "Support")
        val material = keep.joinToString(" ").trim().ifEmpty { ftype?.ifEmpty { null } ?: "PLA" }
        return material.take(40) to finish
    }

    private fun text(b: ByteArray): String? {
        val end = b.indexOf(0).let { if (it < 0) b.size else it }
        return b.copyOfRange(0, end).filter { it >= 0 }.map { it.toInt().toChar() }.joinToString("").trim().ifEmpty { null }
    }

    private fun u16(b: ByteArray, pos: Int) = ((b[pos].toInt() and 0xff) or ((b[pos + 1].toInt() and 0xff) shl 8)).toLong()

    fun parseBlocks(raw: Map<String, String>?): Map<Int, ByteArray> {
        val out = LinkedHashMap<Int, ByteArray>()
        for ((k, v) in raw ?: emptyMap()) {
            val n = k.trim().toIntOrNull() ?: continue
            if (n !in BLOCKS) continue
            val h = v.replace(Regex("""[\s:]"""), "")
            if (!Regex("[0-9a-fA-F]{32}").matches(h)) continue
            out[n] = hex(h)
        }
        return out
    }

    fun parse(blocks: Map<Int, ByteArray>): Info? {
        val info = Info()
        blocks[1]?.let { info.variantId = text(it.copyOfRange(0, 8)); info.materialId = text(it.copyOfRange(8, it.size)) }
        blocks[2]?.let { info.filamentType = text(it) }
        blocks[4]?.let { info.detail = text(it) }
        if (!(info.materialId ?: "").startsWith("GF") && info.filamentType == null) return null
        blocks[5]?.let { b ->
            if (b[3].toInt() != 0 || !(b[0].toInt() == 0 && b[1].toInt() == 0 && b[2].toInt() == 0)) info.colorHex = "#" + hexOf(b.copyOfRange(0, 3))
            val w = u16(b, 4)
            info.weight = if (w in 1..10000) w else null
            val d = ByteBuffer.wrap(b, 8, 4).order(ByteOrder.LITTLE_ENDIAN).float.toDouble()
            info.diameter = if (d > 1.0 && d < 3.5) Py.round(d, 2) else null
        }
        blocks[6]?.let { b ->
            val dt = u16(b, 0); val dh = u16(b, 2); val bed = u16(b, 6); val tmax = u16(b, 8); val tmin = u16(b, 10)
            info.dryTemp = if (dt in 30..120) dt else null
            info.dryHours = if (dh in 1..48) dh.toDouble() else null
            info.bedTemp = if (bed in 1..130) bed else null
            if (tmin in 150..tmax && tmax <= 450) { info.nozzleMin = tmin; info.nozzleMax = tmax }
        }
        blocks[9]?.let { b -> if (b.any { it.toInt() != 0 }) info.trayUid = hexOf(b) }
        blocks[12]?.let { b ->
            val m = Regex("""(\d{4})_(\d{2})_(\d{2})_(\d{2})_(\d{2})""").matchEntire(text(b) ?: "")
            info.produced = m?.let { "${it.groupValues[1]}-${it.groupValues[2]}-${it.groupValues[3]} ${it.groupValues[4]}:${it.groupValues[5]}" }
        }
        blocks[16]?.let { b ->
            if (u16(b, 0) == 2L && u16(b, 2) >= 2) info.extraColors = listOf("#" + hexOf(byteArrayOf(b[7], b[6], b[5])))
        }
        return info
    }
}
