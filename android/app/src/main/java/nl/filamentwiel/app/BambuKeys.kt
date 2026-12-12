package nl.filamentwiel.app

import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Sleutels van Bambu Lab-spooltags (MIFARE Classic 1K), zoals app/bambu.py `keys()` op de server.
 *
 * Bron: de openbare documentatie van de Bambu Research Group (RFID-Tag-Guide, deriveKeys.py):
 * HKDF-SHA256 over de tag-UID, met een vast zout en context "RFID-A\0"; 6 bytes per sector.
 * Alleen om te LEZEN. De tags zijn ondertekend; schrijven of namaken kan en hoort niet.
 */
object BambuKeys {
    private val MASTER = hex("9a759cf2c4f7caff222cb9769b41bc96")
    private val CONTEXT = "RFID-A\u0000".toByteArray(Charsets.US_ASCII)
    const val SECTORS = 16

    /** Blokken die de server gebruikt (sectoren 0–4, zonder sleutelblokken); zie app/bambu.py BLOCKS. */
    val BLOCKS = intArrayOf(1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14, 16, 17)

    fun keys(uid: ByteArray): List<ByteArray> {
        val okm = hkdf(uid, MASTER, CONTEXT, 6 * SECTORS)
        return (0 until SECTORS).map { okm.copyOfRange(it * 6, it * 6 + 6) }
    }

    /** RFC 5869. */
    fun hkdf(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int): ByteArray {
        val prk = hmac(salt, ikm)
        val out = java.io.ByteArrayOutputStream()
        var t = ByteArray(0)
        var i = 1
        while (out.size() < length) {
            t = hmac(prk, t + info + byteArrayOf(i.toByte()))
            out.write(t)
            i++
        }
        return out.toByteArray().copyOf(length)
    }

    private fun hmac(key: ByteArray, data: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(data)
    }

    fun hex(s: String): ByteArray = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    fun toHex(b: ByteArray): String = b.joinToString("") { "%02X".format(it.toInt() and 0xFF) }
}
