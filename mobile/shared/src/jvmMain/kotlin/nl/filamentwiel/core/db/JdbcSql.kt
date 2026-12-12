package nl.filamentwiel.core.db

import java.sql.Connection
import java.sql.DriverManager
import java.sql.PreparedStatement
import java.sql.Statement

/** [Sql] via sqlite-jdbc: voor tests en voor gereedschap op de computer. Niet voor Android. */
class JdbcSql private constructor(private val conn: Connection) : Sql, AutoCloseable {
    private var depth = 0

    override fun query(sql: String, vararg args: Any?): List<Row> = prepare(sql, args).use { st ->
        st.executeQuery().use { rs ->
            val meta = rs.metaData
            val cols = (1..meta.columnCount).map { meta.getColumnLabel(it) }
            val rows = mutableListOf<Row>()
            while (rs.next()) rows += Row(cols, cols.indices.map { norm(rs.getObject(it + 1)) })
            rows
        }
    }

    override fun exec(sql: String, vararg args: Any?): Int = prepare(sql, args).use { it.executeUpdate() }

    override fun insert(sql: String, vararg args: Any?): Long = prepare(sql, args).use { st ->
        st.executeUpdate()
        conn.createStatement().use { s -> s.executeQuery("SELECT last_insert_rowid()").use { it.next(); it.getLong(1) } }
    }

    override fun <T> transaction(block: () -> T): T {
        if (depth > 0) { depth++; try { return block() } finally { depth-- } }
        conn.autoCommit = false
        depth = 1
        try {
            val r = block()
            conn.commit()
            return r
        } catch (e: Throwable) {
            conn.rollback()
            throw e
        } finally {
            depth = 0
            conn.autoCommit = true
        }
    }

    override fun close() = conn.close()

    override fun toString() = "JdbcSql"

    private fun prepare(sql: String, args: Array<out Any?>): PreparedStatement {
        val st = conn.prepareStatement(sql)
        args.forEachIndexed { i, a ->
            when (a) {
                null -> st.setObject(i + 1, null)
                is Boolean -> st.setLong(i + 1, if (a) 1 else 0)
                is Int -> st.setLong(i + 1, a.toLong())
                is Long -> st.setLong(i + 1, a)
                is Float -> st.setDouble(i + 1, a.toDouble())
                is Double -> st.setDouble(i + 1, a)
                is String -> st.setString(i + 1, a)
                is ByteArray -> st.setBytes(i + 1, a)
                else -> st.setString(i + 1, a.toString())
            }
        }
        return st
    }

    private fun norm(v: Any?): Any? = when (v) {
        is Int -> v.toLong()
        is Short -> v.toLong()
        is Float -> v.toDouble()
        else -> v
    }

    companion object {
        /** Opent (of maakt) een database met dezelfde instellingen als de server: foreign keys aan, WAL. */
        fun open(path: String): JdbcSql {
            val c = DriverManager.getConnection("jdbc:sqlite:$path")
            c.createStatement().use { s: Statement ->
                s.execute("PRAGMA foreign_keys = ON")
                if (path != ":memory:") s.execute("PRAGMA journal_mode = WAL")
            }
            return JdbcSql(c)
        }

        /** Los bestand zonder WAL en zonder foreign keys: voor kopieën in back-ups. */
        fun openPlain(path: String): JdbcSql = JdbcSql(DriverManager.getConnection("jdbc:sqlite:$path"))
    }
}
