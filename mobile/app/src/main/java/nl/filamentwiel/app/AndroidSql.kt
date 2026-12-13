package nl.filamentwiel.app

import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteCursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteProgram
import nl.filamentwiel.core.db.Migrator
import nl.filamentwiel.core.db.Row
import nl.filamentwiel.core.db.Sql
import java.io.File

/**
 * [Sql] op de ingebouwde SQLite van Android. Parameters worden met hun echte type gebonden (rawQuery
 * zou alles als tekst binden). Foreign keys aan en WAL, net als op de server.
 */
class AndroidSql private constructor(private val db: SQLiteDatabase) : Sql {
    override fun query(sql: String, vararg args: Any?): List<Row> {
        val cursor = db.rawQueryWithFactory({ _, driver, table, q ->
            bind(q, args)
            SQLiteCursor(driver, table, q)
        }, sql, null, "") // editTable: alleen voor bewerkbare cursors, hier niet gebruikt
        return cursor.use { c ->
            val cols = c.columnNames.toList()
            val rows = ArrayList<Row>(c.count)
            while (c.moveToNext()) rows += Row(cols, cols.indices.map { value(c, it) })
            rows
        }
    }

    override fun exec(sql: String, vararg args: Any?): Int {
        if (returnsRows(sql)) { query(sql, *args); return 0 }
        return db.compileStatement(sql).use { st -> bind(st, args); st.executeUpdateDelete() }
    }

    override fun insert(sql: String, vararg args: Any?): Long =
        db.compileStatement(sql).use { st -> bind(st, args); st.executeInsert() }

    override fun <T> transaction(block: () -> T): T {
        db.beginTransaction() // genest: Android telt zelf mee; alleen de buitenste commit echt
        try {
            val r = block()
            db.setTransactionSuccessful()
            return r
        } finally {
            db.endTransaction()
        }
    }

    override fun close() = db.close()

    private fun bind(p: SQLiteProgram, args: Array<out Any?>) {
        args.forEachIndexed { i, a ->
            val n = i + 1
            when (a) {
                null -> p.bindNull(n)
                is Boolean -> p.bindLong(n, if (a) 1 else 0)
                is Int -> p.bindLong(n, a.toLong())
                is Long -> p.bindLong(n, a)
                is Float -> p.bindDouble(n, a.toDouble())
                is Double -> p.bindDouble(n, a)
                is ByteArray -> p.bindBlob(n, a)
                else -> p.bindString(n, a.toString())
            }
        }
    }

    private fun value(c: Cursor, i: Int): Any? = when (c.getType(i)) {
        Cursor.FIELD_TYPE_NULL -> null
        Cursor.FIELD_TYPE_INTEGER -> c.getLong(i)
        Cursor.FIELD_TYPE_FLOAT -> c.getDouble(i)
        Cursor.FIELD_TYPE_BLOB -> c.getBlob(i)
        else -> c.getString(i)
    }

    private fun returnsRows(sql: String): Boolean {
        val head = sql.trimStart().take(8).uppercase()
        return head.startsWith("SELECT") || head.startsWith("PRAGMA") || head.startsWith("WITH")
    }

    companion object {
        /** Opent de lokale database (files/filaments.db) en past de migraties van de server toe. */
        fun open(context: Context, name: String = "filaments.db"): AndroidSql {
            val file = File(context.filesDir, name)
            val db = SQLiteDatabase.openDatabase(file.path, null, SQLiteDatabase.CREATE_IF_NECESSARY or SQLiteDatabase.ENABLE_WRITE_AHEAD_LOGGING)
            db.setForeignKeyConstraintsEnabled(true)
            return AndroidSql(db).also { Migrator.migrate(it) }
        }

        /** Database op een eigen pad (offline kopie), met WAL en foreign keys; migreren naar keuze. */
        fun openFile(file: File, migrate: Boolean = true): AndroidSql {
            file.parentFile?.mkdirs()
            val db = SQLiteDatabase.openDatabase(file.path, null, SQLiteDatabase.CREATE_IF_NECESSARY or SQLiteDatabase.ENABLE_WRITE_AHEAD_LOGGING)
            db.setForeignKeyConstraintsEnabled(true)
            return AndroidSql(db).also { if (migrate) Migrator.migrate(it) }
        }

        /** Los databasebestand voor back-ups: zonder WAL (één bestand in de zip) en zonder foreign keys. */
        fun openPlain(path: String): AndroidSql {
            val db = SQLiteDatabase.openDatabase(path, null, SQLiteDatabase.CREATE_IF_NECESSARY)
            db.disableWriteAheadLogging()
            return AndroidSql(db)
        }
    }
}
