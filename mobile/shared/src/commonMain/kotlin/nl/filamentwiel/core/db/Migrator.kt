package nl.filamentwiel.core.db

/** Eén genummerd SQL-bestand uit migrations/ (zie het gegenereerde Migrations.kt). */
class Migration(val version: Int, val name: String, val sql: String)

/**
 * Past ontbrekende migraties toe, precies zoals app/db.py op de server: tabel `schema_version`,
 * één transactie per migratie, statements gesplitst zoals `_split_sql`. Daardoor is het databasebestand
 * van de app uitwisselbaar met dat van de server (back-up heen en terug).
 */
object Migrator {
    const val SCHEMA_VERSION_DDL =
        "CREATE TABLE IF NOT EXISTS schema_version ( version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))"

    val latest: Int get() = MIGRATIONS.maxOf { it.version }

    fun currentVersion(db: Sql): Int {
        db.exec(SCHEMA_VERSION_DDL)
        return (db.scalar("SELECT MAX(version) FROM schema_version") as? Number)?.toInt() ?: 0
    }

    /** Geeft de schemaversie na afloop. Een database van een nieuwere server dan de app wordt geweigerd. */
    fun migrate(db: Sql, migrations: List<Migration> = MIGRATIONS): Int {
        var version = currentVersion(db)
        val newest = migrations.maxOfOrNull { it.version } ?: 0
        if (version > newest) {
            throw IllegalStateException("Deze gegevens komen van een nieuwere versie (schema $version, de app kent tot $newest). Werk de app bij.")
        }
        for (m in migrations.sortedBy { it.version }) {
            if (m.version <= version) continue
            db.transaction {
                for (statement in splitSql(m.sql)) db.exec(statement)
                db.exec("INSERT INTO schema_version (version) VALUES (?)", m.version)
            }
            version = m.version
        }
        return version
    }

    /**
     * Splitst een script per regel, zoals de server: hele commentaarregels (`--`) vallen weg, en een
     * statement eindigt op de regel waar het compleet is (`sqlite3.complete_statement`: laatste teken
     * buiten strings en commentaar is `;`). Het resultaat is per statement getrimd.
     */
    fun splitSql(sql: String): List<String> {
        val out = mutableListOf<String>()
        val buf = StringBuilder()
        for (line in sql.split('\n').let { parts -> parts.mapIndexed { i, s -> if (i < parts.size - 1) "$s\n" else s } }) {
            if (line.trim().startsWith("--")) continue
            buf.append(line)
            if (complete(buf)) {
                val s = buf.toString().trim()
                if (s.isNotEmpty()) out += s
                buf.clear()
            }
        }
        val rest = buf.toString().trim()
        if (rest.isNotEmpty()) out += rest
        return out
    }

    /** Benadering van sqlite3_complete zonder triggers (de migraties hebben er geen). */
    internal fun complete(text: CharSequence): Boolean {
        val s = text.toString()
        var i = 0
        var lastSemicolon = false
        while (i < s.length) {
            val c = s[i]
            when {
                c == '\'' || c == '"' || c == '`' -> {
                    val end = s.indexOf(c, i + 1).let { if (it < 0) return false else it }
                    i = end; lastSemicolon = false
                }
                c == '[' -> { i = s.indexOf(']', i + 1).let { if (it < 0) return false else it }; lastSemicolon = false }
                c == '-' && i + 1 < s.length && s[i + 1] == '-' -> {
                    i = s.indexOf('\n', i).let { if (it < 0) s.length else it }
                    continue
                }
                c == '/' && i + 1 < s.length && s[i + 1] == '*' -> {
                    i = s.indexOf("*/", i + 2).let { if (it < 0) return false else it + 1 }
                }
                c == ';' -> lastSemicolon = true
                !c.isWhitespace() -> lastSemicolon = false
            }
            i++
        }
        return lastSemicolon
    }
}
