package nl.filamentwiel.dev

import nl.filamentwiel.core.api.ApiRequest
import nl.filamentwiel.core.api.LocalApi
import nl.filamentwiel.core.api.Settings
import nl.filamentwiel.core.api.plainToJson
import nl.filamentwiel.core.db.JdbcSql
import nl.filamentwiel.core.db.Migrator
import nl.filamentwiel.core.sync.Replica
import nl.filamentwiel.core.sync.UrlTransport
import java.io.File

/**
 * Offline kopie tegen de echte server (tests/test_sync_kotlin.py).
 *
 * SyncCheck <server-url> <map> sync                    → stuurt de wachtrij en haalt de kopie op; JSON-verslag
 * SyncCheck <server-url> <map> call <METHODE> <url> [json]  → aanroep op de kopie (offline wijziging); status + body
 */
fun main(args: Array<String>) {
    val (base, dir, cmd) = args
    val folder = File(dir)
    folder.mkdirs()
    val replica = Replica(folder, { f -> JdbcSql.open(f.path).also { Migrator.migrate(it) } },
        { d, o -> LocalApi(d, Settings(appVersion = "dev", dataDir = folder, mode = "copy", user = "telefoon"), outbox = o) },
        JdbcSql.open(File(folder, "outbox.db").path))
    when (cmd) {
        "sync" -> {
            val rep = replica.sync(UrlTransport(base))
            println(plainToJson(linkedMapOf("sent" to rep.sent.toLong(), "failed" to rep.failed.toLong(), "pending" to rep.pending.toLong(),
                "pulled" to rep.pulled, "photos" to rep.photos.toLong(), "stop" to rep.stop?.name, "error" to rep.error,
                "problems" to replica.outbox.problems().map { it["text"] })))
        }
        "call" -> {
            val body = args.getOrNull(5)
            val r = replica.api().handle(ApiRequest.of(args[3], args[4], body?.toByteArray(), body?.let { "application/json" }))
            println(plainToJson(linkedMapOf("status" to r.status.toLong(), "body" to r.text)))
        }
        else -> error("onbekend: $cmd")
    }
    replica.close()
}
