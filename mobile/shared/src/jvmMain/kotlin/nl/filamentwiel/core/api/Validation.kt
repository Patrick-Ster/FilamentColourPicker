package nl.filamentwiel.core.api

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull
import java.time.LocalDate
import java.time.LocalDateTime

/**
 * Validatie zoals pydantic v2 (lax mode) het doet voor de modellen van de server. De fouten hebben
 * dezelfde vorm als bij FastAPI ({type, loc, msg, input, ctx}), want de webapp vertaalt ze per type
 * naar Nederlandse meldingen (form.js translateError) en de import gebruikt ze in zijn rapport.
 *
 * Gevalideerde waarden: null, String, Long, Double, Boolean, LocalDate, List, Map.
 */
class ErrorItem(val type: String, val loc: List<Any>, val msg: String, val input: Any?, val ctx: Map<String, Any?>? = null) {
    fun toJson(prefix: List<Any> = emptyList()): JsonObject {
        val m = linkedMapOf<String, Any?>("type" to type, "loc" to (prefix + loc), "msg" to msg, "input" to input)
        if (ctx != null) m["ctx"] = ctx
        return toJson(m) as JsonObject
    }

    /** Eerste veldnaam (zonder "body"). */
    val field: String get() = loc.firstOrNull()?.toString() ?: ""
}

class ValidationException(val errors: List<ErrorItem>) : Exception(errors.joinToString { "${it.loc}: ${it.msg}" })

/** Fout uit een eigen validator (ValueError in Python) → type value_error. */
class ValueErr(message: String) : Exception(message)

enum class Kind { STR, INT, FLOAT, BOOL, DATE, ANY, STR_LIST, STR_MAP, MODEL_LIST }

class Field(
    val name: String,
    val kind: Kind,
    val required: Boolean = false,
    val nullable: Boolean = true,
    val default: Any? = null,
    val ge: Double? = null,
    val le: Double? = null,
    val gt: Double? = null,
    val minLength: Int? = null,
    val maxLength: Int? = null,
    val literal: List<String>? = null,
    /** field_validator (mode="after"); mag ValueErr gooien. */
    val check: ((Any?) -> Any?)? = null,
    /** field_validator (mode="before") */
    val before: ((Any?) -> Any?)? = null,
    val model: Model? = null,
)

class Model(
    val fields: List<Field>,
    val forbidExtra: Boolean = false,
    val strip: Boolean = false,
    /** model_validator(mode="before") op de ruwe dict */
    val before: ((MutableMap<String, Any?>) -> Unit)? = null,
    /** model_validator(mode="after"); mag ValueErr gooien */
    val after: ((MutableMap<String, Any?>) -> Unit)? = null,
) {
    private val byName = fields.associateBy { it.name }

    /** Valideer een JSON-object; loc zonder "body". */
    fun validate(input: JsonElement?): MutableMap<String, Any?> = validatePlain(plain(input))

    fun validatePlain(raw: Any?): MutableMap<String, Any?> {
        if (raw !is Map<*, *>) {
            throw ValidationException(listOf(ErrorItem(if (raw == null) "missing" else "model_attributes_type", emptyList(),
                if (raw == null) "Field required" else "Input should be a valid dictionary or object to extract fields from", raw)))
        }
        val data = LinkedHashMap<String, Any?>()
        for ((k, v) in raw) data[k.toString()] = v
        before?.invoke(data)
        val errors = mutableListOf<ErrorItem>()
        val out = LinkedHashMap<String, Any?>()
        for (f in fields) {
            if (!data.containsKey(f.name)) {
                if (f.required) errors += ErrorItem("missing", listOf(f.name), "Field required", rawJsonOf(data))
                else out[f.name] = f.default
                continue
            }
            try {
                out[f.name] = convert(f, data[f.name], listOf(f.name))
            } catch (e: ValidationException) {
                errors += e.errors
            }
        }
        if (forbidExtra) for (k in data.keys) if (k !in byName) {
            errors += ErrorItem("extra_forbidden", listOf(k), "Extra inputs are not permitted", data[k])
        }
        if (errors.isNotEmpty()) throw ValidationException(errors)
        try {
            after?.invoke(out)
        } catch (e: ValueErr) {
            throw ValidationException(listOf(ErrorItem("value_error", emptyList(), "Value error, ${e.message}", rawJsonOf(data), mapOf("error" to emptyMap<String, Any>()))))
        }
        return out
    }

    private fun rawJsonOf(d: Map<String, Any?>): Any? = d

    private fun convert(f: Field, value0: Any?, loc: List<Any>): Any? {
        var value = value0
        if (f.before != null) value = try { f.before.invoke(value) } catch (e: ValueErr) { throw valueError(loc, e, value0) }
        if (value == null) {
            if (f.nullable) return f.check?.let { c -> try { c(null) } catch (e: ValueErr) { throw valueError(loc, e, null) } }
            throw ValidationException(listOf(nullError(f, loc)))
        }
        var v: Any? = when (f.kind) {
            Kind.STR -> str(f, value, loc)
            Kind.INT -> int(value, loc)
            Kind.FLOAT -> float(value, loc)
            Kind.BOOL -> bool(value, loc)
            Kind.DATE -> date(value, loc)
            Kind.ANY -> value
            Kind.STR_LIST -> {
                val list = value as? List<*> ?: throw ValidationException(listOf(ErrorItem("list_type", loc, "Input should be a valid list", value)))
                if (f.maxLength != null && list.size > f.maxLength) throw ValidationException(listOf(tooLong(loc, value, f.maxLength, list.size)))
                val errs = mutableListOf<ErrorItem>()
                val out = list.mapIndexed { i, x ->
                    if (x is String) (if (strip) x.trim() else x) else { errs += ErrorItem("string_type", loc + i, "Input should be a valid string", x); null }
                }
                if (errs.isNotEmpty()) throw ValidationException(errs)
                out
            }
            Kind.STR_MAP -> {
                val map = value as? Map<*, *> ?: throw ValidationException(listOf(ErrorItem("dict_type", loc, "Input should be a valid dictionary", value)))
                if (f.maxLength != null && map.size > f.maxLength) throw ValidationException(listOf(tooLong(loc, value, f.maxLength, map.size, "Dictionary")))
                val errs = mutableListOf<ErrorItem>()
                val out = LinkedHashMap<String, String>()
                for ((k, x) in map) {
                    if (x is String) out[k.toString()] = x else errs += ErrorItem("string_type", loc + k.toString(), "Input should be a valid string", x)
                }
                if (errs.isNotEmpty()) throw ValidationException(errs)
                out
            }
            Kind.MODEL_LIST -> {
                val list = value as? List<*> ?: throw ValidationException(listOf(ErrorItem("list_type", loc, "Input should be a valid list", value)))
                if (f.maxLength != null && list.size > f.maxLength) throw ValidationException(listOf(tooLong(loc, value, f.maxLength, list.size)))
                val errs = mutableListOf<ErrorItem>()
                val out = list.mapIndexed { i, x ->
                    try { f.model!!.validatePlain(x) } catch (e: ValidationException) {
                        errs += e.errors.map { ErrorItem(it.type, loc + i + it.loc, it.msg, it.input, it.ctx) }; null
                    }
                }
                if (errs.isNotEmpty()) throw ValidationException(errs)
                out
            }
        }
        if (f.literal != null && v !in f.literal) {
            val expected = f.literal.map { "'$it'" }.let { if (it.size == 1) it[0] else it.dropLast(1).joinToString(", ") + " or " + it.last() }
            throw ValidationException(listOf(ErrorItem("literal_error", loc, "Input should be $expected", value, mapOf("expected" to expected))))
        }
        if (v is Number) {
            val d = v.toDouble()
            val num: Any = if (v is Long) v else d
            f.gt?.let { if (!(d > it)) throw ValidationException(listOf(ErrorItem("greater_than", loc, "Input should be greater than ${numText(it)}", value, mapOf("gt" to ctxNum(it))))) }
            f.ge?.let { if (!(d >= it)) throw ValidationException(listOf(ErrorItem("greater_than_equal", loc, "Input should be greater than or equal to ${numText(it)}", value, mapOf("ge" to ctxNum(it))))) }
            f.le?.let { if (!(d <= it)) throw ValidationException(listOf(ErrorItem("less_than_equal", loc, "Input should be less than or equal to ${numText(it)}", value, mapOf("le" to ctxNum(it))))) }
            v = num
        }
        if (f.check != null) v = try { f.check.invoke(v) } catch (e: ValueErr) { throw valueError(loc, e, value) }
        return v
    }

    private fun valueError(loc: List<Any>, e: ValueErr, input: Any?) =
        ValidationException(listOf(ErrorItem("value_error", loc, "Value error, ${e.message}", input, mapOf("error" to emptyMap<String, Any>()))))

    private fun nullError(f: Field, loc: List<Any>): ErrorItem = when (f.kind) {
        Kind.STR -> ErrorItem("string_type", loc, "Input should be a valid string", null)
        Kind.INT -> ErrorItem("int_type", loc, "Input should be a valid integer", null)
        Kind.FLOAT -> ErrorItem("float_type", loc, "Input should be a valid number", null)
        Kind.BOOL -> ErrorItem("bool_type", loc, "Input should be a valid boolean", null)
        else -> ErrorItem("missing", loc, "Field required", null)
    }

    private fun tooLong(loc: List<Any>, input: Any?, max: Int, actual: Int, what: String = "List") =
        ErrorItem("too_long", loc, "$what should have at most $max item${if (max == 1) "" else "s"} after validation, not $actual", input,
            mapOf("field_type" to what, "max_length" to max.toLong(), "actual_length" to actual.toLong()))

    private fun str(f: Field, value: Any, loc: List<Any>): String {
        if (value !is String) throw ValidationException(listOf(ErrorItem("string_type", loc, "Input should be a valid string", value)))
        val s = if (strip) value.trim() else value
        f.minLength?.let { if (s.length < it) throw ValidationException(listOf(ErrorItem("string_too_short", loc,
            "String should have at least $it character${if (it == 1) "" else "s"}", value, mapOf("min_length" to it.toLong())))) }
        f.maxLength?.let { if (s.length > it) throw ValidationException(listOf(ErrorItem("string_too_long", loc,
            "String should have at most $it character${if (it == 1) "" else "s"}", value, mapOf("max_length" to it.toLong())))) }
        return s
    }

    companion object {
        fun numText(d: Double): String = if (d == Math.floor(d) && kotlin.math.abs(d) < 1e15) d.toLong().toString() else d.toString()
        fun ctxNum(d: Double): Any = if (d == Math.floor(d) && kotlin.math.abs(d) < 1e15) d.toLong() else d

        fun int(value: Any, loc: List<Any>): Long = when (value) {
            is Boolean -> if (value) 1L else 0L
            is Long -> value
            is Int -> value.toLong()
            is Double -> if (value == Math.floor(value) && !value.isInfinite()) value.toLong()
                else throw ValidationException(listOf(ErrorItem("int_from_float", loc, "Input should be a valid integer, got a number with a fractional part", value)))
            is String -> {
                val t = value.trim().replace("_", "")
                t.toLongOrNull() ?: t.toDoubleOrNull()?.takeIf { it == Math.floor(it) && !it.isInfinite() && t.contains('.') }?.toLong()
                ?: throw ValidationException(listOf(ErrorItem("int_parsing", loc, "Input should be a valid integer, unable to parse string as an integer", value)))
            }
            else -> throw ValidationException(listOf(ErrorItem("int_type", loc, "Input should be a valid integer", value)))
        }

        fun float(value: Any, loc: List<Any>): Double = when (value) {
            is Boolean -> if (value) 1.0 else 0.0
            is Number -> value.toDouble()
            is String -> value.trim().let { t ->
                when (t.lowercase()) { "inf", "infinity", "+inf" -> Double.POSITIVE_INFINITY; "-inf", "-infinity" -> Double.NEGATIVE_INFINITY; "nan" -> Double.NaN
                    else -> if (t.matches(Regex("""[+-]?(\d[\d_]*\.?\d*([eE][+-]?\d+)?|\.\d+([eE][+-]?\d+)?)"""))) t.replace("_", "").toDouble() else null }
            } ?: throw ValidationException(listOf(ErrorItem("float_parsing", loc, "Input should be a valid number, unable to parse string as a number", value)))
            else -> throw ValidationException(listOf(ErrorItem("float_type", loc, "Input should be a valid number", value)))
        }

        private val TRUE = setOf("1", "on", "t", "true", "y", "yes")
        private val FALSE = setOf("0", "off", "f", "false", "n", "no")

        fun bool(value: Any, loc: List<Any>): Boolean = when (value) {
            is Boolean -> value
            is Long, is Int -> when ((value as Number).toLong()) { 0L -> false; 1L -> true
                else -> throw ValidationException(listOf(ErrorItem("bool_parsing", loc, "Input should be a valid boolean, unable to interpret input", value))) }
            is Double -> when (value) { 0.0 -> false; 1.0 -> true
                else -> throw ValidationException(listOf(ErrorItem("bool_parsing", loc, "Input should be a valid boolean, unable to interpret input", value))) }
            is String -> value.trim().lowercase().let { if (it in TRUE) true else if (it in FALSE) false else null }
                ?: throw ValidationException(listOf(ErrorItem("bool_parsing", loc, "Input should be a valid boolean, unable to interpret input", value)))
            else -> throw ValidationException(listOf(ErrorItem("bool_type", loc, "Input should be a valid boolean", value)))
        }

        fun date(value: Any, loc: List<Any>): LocalDate {
            if (value is String) {
                val s = value.trim()
                try { return LocalDate.parse(s) } catch (e: Exception) { }
                try {
                    val t = LocalDateTime.parse(s.replace(' ', 'T').removeSuffix("Z").substringBefore('+'))
                    if (t.toLocalTime() == java.time.LocalTime.MIDNIGHT) return t.toLocalDate()
                    throw ValidationException(listOf(ErrorItem("date_from_datetime_inexact", loc, "Datetimes provided to dates should have zero time - e.g. be exact dates", value)))
                } catch (e: ValidationException) { throw e } catch (e: Exception) { }
                throw ValidationException(listOf(ErrorItem("date_from_datetime_parsing", loc, "Input should be a valid date or datetime, invalid character in year", value,
                    mapOf("error" to "invalid character in year"))))
            }
            throw ValidationException(listOf(ErrorItem("date_type", loc, "Input should be a valid date", value)))
        }

        /** JsonElement → gewone Kotlin-waarden (Map, List, String, Long, Double, Boolean, null). */
        fun plain(e: JsonElement?): Any? = when (e) {
            null, JsonNull -> null
            is JsonObject -> LinkedHashMap<String, Any?>().apply { for ((k, v) in e) put(k, plain(v)) }
            is JsonArray -> e.map { plain(it) }
            is JsonPrimitive -> when {
                e.isString -> e.content
                e.booleanOrNull != null -> e.booleanOrNull
                e.content.let { it.contains('.') || it.contains('e') || it.contains('E') } -> e.doubleOrNull
                else -> e.longOrNull ?: e.doubleOrNull
            }
        }

        /** "" (na strip) → null voor alle velden: _empty_to_none van de server. */
        fun blankToNull(d: MutableMap<String, Any?>) {
            for (k in d.keys.toList()) { val v = d[k]; if (v is String && v.isBlank()) d[k] = null }
        }
    }
}

/** 422 zoals FastAPI bij een ongeldige body: {"detail": [ {type, loc: ["body", …], …} ]}. */
fun validationResponse(e: ValidationException, prefix: String = "body"): ApiResponse =
    ApiResponse.json(obj("detail" to e.errors.map { it.toJson(listOf(prefix)) }), 422)

/** toJson met LocalDate als ISO-tekst. */
internal fun plainToJson(v: Any?): JsonElement = when (v) {
    is LocalDate -> JsonPrimitive(v.toString())
    is Map<*, *> -> JsonObject(v.entries.associate { (k, x) -> k.toString() to plainToJson(x) })
    is Iterable<*> -> JsonArray(v.map(::plainToJson))
    else -> toJson(v)
}
