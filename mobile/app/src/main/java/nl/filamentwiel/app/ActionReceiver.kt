package nl.filamentwiel.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import kotlin.concurrent.thread

/** Knoppen in meldingen die iets doen zonder de app te openen. Nu alleen "Nu back-uppen". */
class ActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != BACKUP) return
        val app = context.applicationContext
        val pending = goAsync()
        Notifier.backupBusy(app)
        thread(name = "backup") {
            try {
                val config = ServerConfig(app)
                if (config.useLocal) {
                    when (val r = Sync.backupLocal(app)) {
                        is Sync.Result.Ok -> {
                            Sync.run(app)
                            Notifier.backupResult(app, true, r.json.optString("name").ifEmpty { "De back-up staat in de app." })
                        }
                        is Sync.Result.Failed -> Notifier.backupResult(app, false, r.error)
                    }
                    return@thread
                }
                val origin = intent.getStringExtra("origin")?.takeIf { it in config.origins() }
                    ?: config.last?.takeIf { it in config.origins() }
                    ?: config.pick().first?.url
                if (origin == null) {
                    Notifier.backupResult(app, false, "Server niet bereikbaar")
                } else when (val r = Sync.post(origin, "/api/backups")) {
                    is Sync.Result.Ok -> {
                        val name = r.json.optString("name").ifEmpty { null }
                        Sync.run(app) // haalt het opgeloste probleem op; de widget volgt
                        Notifier.backupResult(app, true, name ?: "De back-up staat in de back-upmap van de server.")
                    }
                    is Sync.Result.Failed -> Notifier.backupResult(app, false, r.error)
                }
            } catch (e: Exception) {
                Notifier.backupResult(app, false, e.message ?: e.javaClass.simpleName)
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        const val BACKUP = "nl.filamentwiel.app.BACKUP"
    }
}
