package nl.filamentwiel.app

import nl.filamentwiel.core.model.Ids
import java.io.File
import java.io.InputStream
import java.security.SecureRandom

/**
 * Filament-ID uit een QR-code of link: `filamentwiel://f/F012` (QR-labels uit de app zonder server),
 * `https://…/f/F012` (labels van de server) of alleen `F012`/`f12`.
 */
object Links {
    private val PATH_ID = Regex("""/f/(F?\s*\d{1,3})(?:[/?#]|$)""", RegexOption.IGNORE_CASE)

    fun idFrom(text: String?): String? {
        val t = text?.trim().orEmpty()
        if (t.isEmpty() || t.length > 500) return null
        Ids.normalize(t)?.let { return it }
        PATH_ID.find(t)?.let { return Ids.normalize(it.groupValues[1]) }
        return null
    }
}

/**
 * Bestanden die met de app gedeeld worden (G-code/3MF): tijdelijk in de cache, op te halen door de
 * webapp via https://appassets.androidplatform.net/__shared/<token>. Het token is willekeurig (128 bit);
 * oude bestanden (> 1 uur) worden bij elke nieuwe opgeruimd.
 */
object SharedFiles {
    const val MAX_BYTES = 500L * 1024 * 1024
    private val TOKEN = Regex("^[0-9a-f]{32}$")

    class TooLarge : Exception("Bestand groter dan 500 MB")

    private fun dir(cache: File) = File(cache, "shared").apply { mkdirs() }

    fun store(cache: File, input: InputStream, now: Long = System.currentTimeMillis()): String {
        val d = dir(cache)
        d.listFiles()?.filter { now - it.lastModified() > 3_600_000 }?.forEach { it.delete() }
        val token = ByteArray(16).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
        val out = File(d, token)
        try {
            input.use { src ->
                out.outputStream().use { dst ->
                    val buf = ByteArray(64 * 1024)
                    var total = 0L
                    while (true) {
                        val n = src.read(buf)
                        if (n < 0) break
                        total += n
                        if (total > MAX_BYTES) throw TooLarge()
                        dst.write(buf, 0, n)
                    }
                }
            }
        } catch (e: Exception) {
            out.delete()
            throw e
        }
        return token
    }

    fun open(cache: File, token: String): File? =
        if (TOKEN.matches(token)) File(dir(cache), token).takeIf { it.isFile } else null
}
