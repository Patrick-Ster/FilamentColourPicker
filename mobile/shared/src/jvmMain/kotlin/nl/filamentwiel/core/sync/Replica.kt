package nl.filamentwiel.core.sync

import nl.filamentwiel.core.api.LocalApi
import nl.filamentwiel.core.db.Sql
import java.io.File
import java.time.Instant

/**
 * De offline kopie van de serverdatabase op de telefoon, in een eigen map (los van de modus
 * "alleen op deze telefoon"): `copy.db`, `photos/` en de wachtrij `outbox.db`.
 *
 * Met verbinding werkt de app rechtstreeks op de server; de kopie wordt dan alleen ververst. Zonder
 * verbinding werkt de webapp op de kopie en komt elke wijziging in de wachtrij. [sync] stuurt eerst de
 * wachtrij en vervangt daarna de kopie door de actuele versie van de server.
 *
 * Niet gelijktijdig aanroepen: op Android loopt alles over de ene API-thread van LocalEngine.
 */
class Replica(
    val dir: File,
    /** Opent (en migreert) een database met WAL en foreign keys. */
    private val openDb: (File) -> Sql,
    private val makeApi: (Sql, Outbox) -> LocalApi,
    outboxDb: Sql,
) {
    val outbox = Outbox(outboxDb)
    val dbFile = File(dir, "copy.db")
    val photosDir = File(dir, "photos")
    private var db: Sql? = null
    private var current: LocalApi? = null

    init { dir.mkdirs(); photosDir.mkdirs() }

    /** Er is minstens één keer een kopie van de server opgehaald. */
    val ready: Boolean get() = dbFile.exists() && outbox.meta("pulled_at") != null

    fun api(): LocalApi = current ?: run {
        val d = openDb(dbFile)
        db = d
        makeApi(d, outbox).also { current = it }
    }

    fun close() {
        current = null
        db?.close(); db = null
    }

    data class Report(
        val sent: Int = 0,
        val failed: Int = 0,
        val pending: Int = 0,
        val pulled: Boolean = false,
        val photos: Int = 0,
        val stop: SyncClient.Stop? = null,
        val error: String? = null,
    ) {
        val ok get() = stop == null && error == null
    }

    fun status(): Map<String, Any?> = linkedMapOf(
        "pending" to outbox.count.toLong(), "problems" to outbox.problems(),
        "pulled_at" to outbox.meta("pulled_at"), "server_version" to outbox.meta("server_version"),
        "last_error" to outbox.meta("last_error"),
    )

    /** Wachtrij versturen; is die leeg, dan de kopie vervangen door die van de server. */
    fun sync(transport: Transport): Report {
        val client = SyncClient(outbox, transport)
        val push = client.push()
        if (push.stop != null) {
            outbox.meta("last_error", push.error ?: push.stop.name)
            return Report(push.sent, push.failed, outbox.count, stop = push.stop, error = push.error)
        }
        if (outbox.count > 0) return Report(push.sent, push.failed, outbox.count)
        val tmp = File(dir, "copy.db.download")
        val version = try { client.fetchSnapshot(tmp) } catch (e: SyncError) {
            tmp.delete()
            outbox.meta("last_error", e.message)
            return Report(push.sent, push.failed, 0, error = e.message)
        }
        install(tmp)
        val d = db!!
        outbox.transaction {
            outbox.clearMap()
            outbox.meta("max_spool", (d.scalar("SELECT IFNULL(MAX(id), 0) FROM spools") as Number).toString())
            outbox.meta("max_job", (d.scalar("SELECT IFNULL(MAX(id), 0) FROM jobs") as Number).toString())
            outbox.meta("max_history", (d.scalar("SELECT IFNULL(MAX(id), 0) FROM history") as Number).toString())
            outbox.meta("pulled_at", Instant.now().toString())
            outbox.meta("server_version", version.toString())
            outbox.meta("last_error", null)
        }
        // Foto's: ontbrekende ophalen, niet meer gebruikte weggooien.
        val names = d.query("SELECT photo FROM filaments WHERE photo IS NOT NULL").mapNotNull { it.string("photo") }.toSet()
        val got = client.fetchPhotos(names, photosDir)
        photosDir.listFiles()?.filter { it.isFile && it.name !in names }?.forEach { it.delete() }
        return Report(push.sent, push.failed, 0, pulled = true, photos = got)
    }

    /** De opgehaalde database op de plek van de kopie zetten en opnieuw openen (met migraties). */
    private fun install(downloaded: File) {
        close()
        for (suffix in listOf("", "-wal", "-shm", "-journal")) File(dbFile.path + suffix).delete()
        if (!downloaded.renameTo(dbFile)) { downloaded.copyTo(dbFile, overwrite = true); downloaded.delete() }
        api()
    }
}
