package nl.filamentwiel.core.db

/**
 * Minimale SQLite-toegang, met rijen op kolomnaam zoals `sqlite3.Row` op de server. Elk platform
 * levert een implementatie: Android `android.database.sqlite`, JVM (tests) JDBC, iOS later SQLiter.
 *
 * Parameters: null, Long/Int, Double/Float, String, Boolean (als 0/1) en ByteArray.
 */
interface Sql {
    fun query(sql: String, vararg args: Any?): List<Row>

    /** Uitvoeren zonder resultaat; geeft het aantal gewijzigde rijen. */
    fun exec(sql: String, vararg args: Any?): Int

    /** INSERT; geeft de rowid van de nieuwe rij. */
    fun insert(sql: String, vararg args: Any?): Long

    /** Alles in [block] in één transactie; genest is één transactie (de buitenste beslist). */
    fun <T> transaction(block: () -> T): T

    fun close()

    fun one(sql: String, vararg args: Any?): Row? = query(sql, *args).firstOrNull()

    /** Eerste kolom van de eerste rij. */
    fun scalar(sql: String, vararg args: Any?): Any? = one(sql, *args)?.get(0)
}

/** Eén rij; waarden zijn null, Long, Double, String of ByteArray (zoals SQLite ze opslaat). */
class Row(val columns: List<String>, private val values: List<Any?>) {
    private val index: Map<String, Int> by lazy { columns.withIndex().associate { (i, c) -> c to i } }

    operator fun get(i: Int): Any? = values[i]
    operator fun get(name: String): Any? = values[index[name] ?: error("Geen kolom '$name' (wel: $columns)")]
    fun has(name: String) = name in index

    fun string(name: String): String? = get(name)?.toString()
    fun long(name: String): Long? = when (val v = get(name)) { null -> null; is Long -> v; is Number -> v.toLong(); else -> v.toString().toLongOrNull() }
    fun int(name: String): Int? = long(name)?.toInt()
    fun double(name: String): Double? = when (val v = get(name)) { null -> null; is Number -> v.toDouble(); else -> v.toString().toDoubleOrNull() }
    fun bool(name: String): Boolean = (long(name) ?: 0L) != 0L
    fun bytes(name: String): ByteArray? = get(name) as? ByteArray

    fun toMap(): Map<String, Any?> = columns.withIndex().associate { (i, c) -> c to values[i] }
    override fun toString() = toMap().toString()
}
