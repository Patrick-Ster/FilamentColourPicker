package nl.filamentwiel.core.api

import nl.filamentwiel.core.model.PyJson
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/** Antwoord met een bestand dat de platformlaag zelf streamt (back-ups, foto's). */
class FileResponse(val file: File, contentType: String, headers: Map<String, String> = emptyMap()) :
    ApiResponse(200, ByteArray(0), contentType, headers)

/** Bestand uit een multipart/form-data-body. */
class Upload(val name: String, val filename: String?, val contentType: String?, val data: ByteArray)

/** multipart/form-data lezen (zoals de webapp met FormData verstuurt). */
fun ApiRequest.form(): Map<String, Upload> {
    val ct = contentType ?: return emptyMap()
    if (!ct.startsWith("multipart/form-data", ignoreCase = true)) return emptyMap()
    val boundary = Regex("boundary=\"?([^\";]+)\"?").find(ct)?.groupValues?.get(1) ?: return emptyMap()
    val data = body ?: return emptyMap()
    val delim = "--$boundary".toByteArray(Charsets.ISO_8859_1)
    val out = LinkedHashMap<String, Upload>()
    var pos = indexOf(data, delim, 0)
    while (pos >= 0) {
        var start = pos + delim.size
        if (start + 1 < data.size && data[start] == '-'.code.toByte() && data[start + 1] == '-'.code.toByte()) break
        if (start + 1 < data.size && data[start] == '\r'.code.toByte()) start += 2 else if (start < data.size && data[start] == '\n'.code.toByte()) start += 1
        val headerEnd = indexOf(data, "\r\n\r\n".toByteArray(), start).takeIf { it >= 0 } ?: break
        val headers = String(data, start, headerEnd - start, Charsets.UTF_8).split("\r\n")
        val next = indexOf(data, delim, headerEnd + 4)
        if (next < 0) break
        var end = next
        if (end >= 2 && data[end - 2] == '\r'.code.toByte() && data[end - 1] == '\n'.code.toByte()) end -= 2
        val content = data.copyOfRange(headerEnd + 4, end)
        var name: String? = null; var filename: String? = null; var type: String? = null
        for (h in headers) {
            val lower = h.lowercase()
            if (lower.startsWith("content-disposition:")) {
                name = Regex("""\bname="([^"]*)"""").find(h)?.groupValues?.get(1)
                filename = Regex("""\bfilename="([^"]*)"""").find(h)?.groupValues?.get(1)
            } else if (lower.startsWith("content-type:")) type = h.substringAfter(':').trim()
        }
        if (name != null && name !in out) out[name] = Upload(name, filename, type, content)
        pos = next
    }
    return out
}

private fun indexOf(data: ByteArray, pat: ByteArray, from: Int): Int {
    var i = maxOf(0, from)
    outer@ while (i <= data.size - pat.size) {
        for (j in pat.indices) if (data[i + j] != pat[j]) { i++; continue@outer }
        return i
    }
    return -1
}

/** Gebeurtenissen (scans, printopdrachten) live naar de webapp: zoals tags.Hub op de server. */
class Hub {
    private val listeners = CopyOnWriteArrayList<(String) -> Unit>()

    fun subscribe(listener: (String) -> Unit): () -> Unit {
        listeners += listener
        return { listeners -= listener }
    }

    val count: Int get() = listeners.size

    fun publish(event: Map<String, Any?>) {
        val data = PyJson.dumps(event)
        for (l in listeners) try { l(data) } catch (e: Exception) { }
    }
}

/** Foto verwerken (draaien, verkleinen, JPEG); de platformlaag levert dit. Gooit [PhotoError]. */
fun interface PhotoProcessor {
    fun process(data: ByteArray): ByteArray
}

class PhotoError(message: String) : Exception(message)

/** urllib.parse.quote */
fun pyQuote(s: String, safe: String = "/"): String {
    val sb = StringBuilder()
    for (b in s.toByteArray(Charsets.UTF_8)) {
        val c = (b.toInt() and 0xff).toChar()
        if (c in 'A'..'Z' || c in 'a'..'z' || c in '0'..'9' || c in "_.-~" || c in safe) sb.append(c)
        else sb.append('%').append("%02X".format(b.toInt() and 0xff))
    }
    return sb.toString()
}
