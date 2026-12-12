package nl.filamentwiel.core.model

import java.time.LocalDate

/**
 * json.dumps zoals Python het schrijft (scheidingstekens ", " en ": ", ensure_ascii, indent). Nodig
 * waar tekst in de database of in een bestand byte-gelijk moet zijn aan wat de server maakt
 * (extra_colors, logboek, export).
 */
object PyJson {
    fun dumps(v: Any?, ensureAscii: Boolean = true, indent: Int? = null): String =
        StringBuilder().also { write(it, v, ensureAscii, indent, 0) }.toString()

    private fun write(sb: StringBuilder, v: Any?, ascii: Boolean, indent: Int?, level: Int) {
        when (v) {
            null -> sb.append("null")
            is Boolean -> sb.append(if (v) "true" else "false")
            is Long, is Int, is Short -> sb.append(v.toString())
            is Double -> sb.append(num(v))
            is Float -> sb.append(num(v.toDouble()))
            is String -> str(sb, v, ascii)
            is LocalDate -> str(sb, v.toString(), ascii)
            is Map<*, *> -> {
                if (v.isEmpty()) { sb.append("{}"); return }
                sb.append('{')
                var first = true
                for ((k, x) in v) {
                    if (!first) sb.append(if (indent == null) ", " else ",")
                    first = false
                    nl(sb, indent, level + 1)
                    str(sb, k.toString(), ascii)
                    sb.append(": ")
                    write(sb, x, ascii, indent, level + 1)
                }
                nl(sb, indent, level)
                sb.append('}')
            }
            is Iterable<*> -> {
                val list = v.toList()
                if (list.isEmpty()) { sb.append("[]"); return }
                sb.append('[')
                list.forEachIndexed { i, x ->
                    if (i > 0) sb.append(if (indent == null) ", " else ",")
                    nl(sb, indent, level + 1)
                    write(sb, x, ascii, indent, level + 1)
                }
                nl(sb, indent, level)
                sb.append(']')
            }
            is Array<*> -> write(sb, v.toList(), ascii, indent, level)
            else -> str(sb, v.toString(), ascii)
        }
    }

    private fun nl(sb: StringBuilder, indent: Int?, level: Int) {
        if (indent == null) return
        sb.append('\n')
        repeat(indent * level) { sb.append(' ') }
    }

    /** float.__repr__: 1.0, 0.1, 1e-05, 1e+16, inf → Infinity (zoals json.dumps). */
    fun num(d: Double): String {
        if (d.isNaN()) return "NaN"
        if (d.isInfinite()) return if (d > 0) "Infinity" else "-Infinity"
        val s = d.toString()
        if (!s.contains('E')) return s
        val bd = java.math.BigDecimal(s)
        val exp = bd.precision() - bd.scale() - 1
        if (exp in -5..15) return bd.toPlainString().let { if (it.contains('.')) it else "$it.0" }
        val mant = s.substringBefore('E').removeSuffix(".0")
        val e = s.substringAfter('E').toInt()
        return mant + "e" + (if (e < 0) "-" else "+") + kotlin.math.abs(e).toString().padStart(2, '0')
    }

    private fun str(sb: StringBuilder, s: String, ascii: Boolean) {
        sb.append('"')
        for (ch in s) {
            when {
                ch == '"' -> sb.append("\\\"")
                ch == '\\' -> sb.append("\\\\")
                ch == '\n' -> sb.append("\\n")
                ch == '\r' -> sb.append("\\r")
                ch == '\t' -> sb.append("\\t")
                ch == '\b' -> sb.append("\\b")
                ch == '\u000c' -> sb.append("\\f")
                ch.code < 0x20 || (ascii && ch.code > 0x7e) -> sb.append("\\u").append(ch.code.toString(16).padStart(4, '0'))
                else -> sb.append(ch)
            }
        }
        sb.append('"')
    }
}

/** Gelijkheid zoals Python: 1 == 1.0, lijsten en dicts element voor element. */
fun pyEq(a: Any?, b: Any?): Boolean = when {
    a is Number && b is Number && a !is Boolean && b !is Boolean -> a.toDouble() == b.toDouble()
    a is Boolean && b is Number -> (if (a) 1.0 else 0.0) == b.toDouble()
    a is Number && b is Boolean -> a.toDouble() == (if (b) 1.0 else 0.0)
    a is List<*> && b is List<*> -> a.size == b.size && a.indices.all { pyEq(a[it], b[it]) }
    a is Map<*, *> && b is Map<*, *> -> a.size == b.size && a.keys.all { b.containsKey(it) && pyEq(a[it], b[it]) }
    else -> a == b
}
