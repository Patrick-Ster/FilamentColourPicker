package nl.filamentwiel.core.api

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Een verzoek van de webapp, zoals de fetch-shim het doorgeeft. */
class ApiRequest(
    val method: String,
    val path: String,
    val query: Map<String, List<String>> = emptyMap(),
    val body: ByteArray? = null,
    val contentType: String? = null,
    /** Kopregels met kleine letters als sleutel. */
    val headers: Map<String, String> = emptyMap(),
) {
    /** Adres waarop de webapp draait (bv. https://appassets.androidplatform.net), voor QR-labels. */
    var origin: String? = null

    /** Padparameters uit de route, bijv. {fid}. Gezet door de router. */
    var params: Map<String, String> = emptyMap()
        internal set

    fun param(name: String): String = params[name] ?: error("Geen padparameter $name")
    fun q(name: String): String? = query[name]?.firstOrNull()

    fun json(): JsonElement {
        val raw = body?.decodeToString().orEmpty()
        if (raw.isBlank()) throw ApiError(422, "Lege body")
        return try { JSON.parseToJsonElement(raw) } catch (e: Exception) { throw ApiError(422, "Ongeldige JSON") }
    }

    companion object {
        /** "/api/x?a=1&b=2" → pad + query (URL-decodering zoals een server). */
        fun of(method: String, url: String, body: ByteArray? = null, contentType: String? = null, headers: Map<String, String> = emptyMap()): ApiRequest {
            val path = url.substringBefore('?').substringBefore('#')
            val qs = url.substringAfter('?', "").substringBefore('#')
            val query = LinkedHashMap<String, MutableList<String>>()
            if (qs.isNotEmpty()) for (part in qs.split('&')) {
                if (part.isEmpty()) continue
                val k = decode(part.substringBefore('='))
                val v = decode(part.substringAfter('=', ""))
                query.getOrPut(k) { mutableListOf() } += v
            }
            return ApiRequest(method.uppercase(), decode(path, plus = false), query, body, contentType, headers)
        }

        internal fun decode(s: String, plus: Boolean = true): String {
            if ('%' !in s && (!plus || '+' !in s)) return s
            val bytes = ArrayList<Byte>(s.length)
            var i = 0
            while (i < s.length) {
                val c = s[i]
                when {
                    c == '+' && plus -> { bytes += ' '.code.toByte(); i++ }
                    c == '%' && i + 2 < s.length -> {
                        val h = s.substring(i + 1, i + 3).toIntOrNull(16)
                        if (h == null) { bytes += c.code.toByte(); i++ } else { bytes += h.toByte(); i += 3 }
                    }
                    else -> { c.toString().encodeToByteArray().forEach { bytes += it }; i++ }
                }
            }
            return bytes.toByteArray().decodeToString()
        }
    }
}

open class ApiResponse(
    val status: Int,
    val body: ByteArray,
    val contentType: String = "application/json",
    val headers: Map<String, String> = emptyMap(),
) {
    val text: String get() = body.decodeToString()

    companion object {
        fun json(value: JsonElement, status: Int = 200) = ApiResponse(status, JSON.encodeToString(JsonElement.serializer(), value).encodeToByteArray())
        fun noContent() = ApiResponse(204, ByteArray(0))
        fun text(body: String, contentType: String, status: Int = 200, headers: Map<String, String> = emptyMap()) =
            ApiResponse(status, body.encodeToByteArray(), contentType, headers)
        fun redirect(location: String, status: Int = 303) = ApiResponse(status, ByteArray(0), "text/plain", mapOf("Location" to location))
    }
}

/** Fout met dezelfde vorm als FastAPI: {"detail": "..."} en een HTTP-status. */
class ApiError(val status: Int, val detail: String) : Exception(detail)

val JSON = Json { ignoreUnknownKeys = true; explicitNulls = true; encodeDefaults = true }

/** Kleine bouwhulp voor JSON-antwoorden: obj("id" to "F001", "n" to 3). */
fun obj(vararg pairs: Pair<String, Any?>): JsonObject = JsonObject(pairs.associate { (k, v) -> k to toJson(v) })

fun toJson(v: Any?): JsonElement = when (v) {
    null -> JsonNull
    is JsonElement -> v
    is String -> JsonPrimitive(v)
    is Boolean -> JsonPrimitive(v)
    is Number -> JsonPrimitive(v)
    is Map<*, *> -> JsonObject(v.entries.associate { (k, x) -> k.toString() to toJson(x) })
    is Iterable<*> -> kotlinx.serialization.json.JsonArray(v.map(::toJson))
    is Array<*> -> kotlinx.serialization.json.JsonArray(v.map(::toJson))
    else -> JsonPrimitive(v.toString())
}
