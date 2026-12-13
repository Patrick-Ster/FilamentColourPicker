package nl.filamentwiel.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build

/**
 * Drie kanalen, elk apart uit te zetten in de Android-instellingen:
 * - print: de print die nu loopt (blijvend, met aftellende tijd) en "zou klaar moeten zijn";
 * - voorraad: een filament is net bijna op of op;
 * - server: de automatische back-up is mislukt of loopt niet meer.
 */
object Notifier {
    private fun t(context: Context, nl: String, en: String) = Lang.t(context, nl, en)

    const val CH_PRINT = "print"
    const val CH_STOCK = "stock"
    const val CH_SERVER = "server"

    private const val ID_PRINT = 1
    private const val ID_PRINT_DONE = 2
    const val ID_BACKUP = 3
    private const val ID_STOCK_SUMMARY = 4
    private const val ID_STOCK_BASE = 1000

    fun channels(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannels(listOf(
            NotificationChannel(CH_PRINT, t(context, "Print loopt nu", "Print running"), NotificationManager.IMPORTANCE_LOW).apply {
                description = t(context, "Voortgang van de print die nu loopt, en een seintje als hij klaar zou moeten zijn",
                    "Progress of the running print, and a heads-up when it should be done")
            },
            NotificationChannel(CH_STOCK, t(context, "Voorraad", "Stock"), NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = t(context, "Een filament is bijna op of op", "A filament is running low or out")
            },
            NotificationChannel(CH_SERVER, t(context, "Back-up", "Backup"), NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = t(context, "De automatische back-up is mislukt of loopt niet meer", "The automatic backup failed or no longer runs")
            },
        ))
    }

    fun apply(context: Context, e: Today.Events, s: Today.Snapshot, origin: String) {
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        channels(context)
        val now = System.currentTimeMillis()
        val allowed = nm.areNotificationsEnabled()

        // print: blijvende melding zolang er een print loopt
        val job = s.job
        if (job == null) nm.cancel(ID_PRINT)
        else if (allowed && (job.remainingMs(now) ?: 1) > 0) nm.notify(ID_PRINT, printing(context, job, now))
        else nm.cancel(ID_PRINT)
        if (job == null) nm.cancel(ID_PRINT_DONE)
        e.jobDone?.let { if (allowed) nm.notify(ID_PRINT_DONE, printDone(context, it)) }

        // voorraad
        if (allowed && e.newLow.isNotEmpty()) {
            if (e.newLow.size > 3) nm.notify(ID_STOCK_SUMMARY, stockSummary(context, e.newLow))
            else e.newLow.forEach { nm.notify(ID_STOCK_BASE + (it.id.hashCode() and 0xFFFF), stock(context, it)) }
        }

        // server
        if (e.backupResolved) nm.cancel(ID_BACKUP)
        e.backupProblem?.let { if (allowed) nm.notify(ID_BACKUP, backup(context, it, origin)) }
    }

    // ---------- meldingen ----------

    private fun base(context: Context, channel: String) =
        Notification.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(0xFF16161A.toInt())
            .setShowWhen(true)

    private fun printing(context: Context, job: Today.Job, now: Long): Notification {
        val pct = job.percent(now)
        val left = job.remainingMs(now)
        val title = if (pct != null) "${job.name} · $pct %" else job.name
        val en = Lang.en(context)
        val text = listOfNotNull(left?.let { Today.remainingText(it, en) }, job.printer).joinToString(" · ").ifEmpty { t(context, "Print loopt", "Printing") }
        val b = base(context, CH_PRINT)
            .setSubText(t(context, "Print loopt nu", "Print running"))
            .setContentTitle(title)
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_PROGRESS)
            .setContentIntent(open(context, "today", null, 10))
        if (pct != null) b.setProgress(100, pct, false) else b.setProgress(0, 0, true)
        job.endsAt()?.let { b.setWhen(it).setUsesChronometer(true).setChronometerCountDown(true) }
        Today.argb(job.color)?.let { b.setColor(it).setColorized(false) }
        return b.build()
    }

    private fun printDone(context: Context, job: Today.Job) =
        base(context, CH_PRINT)
            .setSubText(t(context, "Print loopt nu", "Print running"))
            .setContentTitle(t(context, "${job.name} zou klaar moeten zijn", "${job.name} should be done"))
            .setContentText(listOfNotNull(job.printer, t(context, "rond de print af om het verbruik af te boeken", "finish the print to deduct the usage")).joinToString(" · "))
            .setAutoCancel(true)
            .setContentIntent(open(context, "today", null, 11))
            .build()

    private fun stock(context: Context, l: Today.Low): Notification {
        val req = l.id.hashCode() and 0xFFFF
        val en = Lang.en(context)
        val b = base(context, CH_STOCK)
            .setSubText(t(context, "Voorraad", "Stock"))
            .setContentTitle("${l.id} ${l.name} ${when {
                l.empty -> t(context, "is op", "is out")
                l.state == "soon" -> t(context, "is binnenkort op", "runs out soon")
                else -> t(context, "is bijna op", "is running low")
            }}")
            .setContentText(when {
                l.empty -> t(context, "Geen voorraad meer.", "No stock left.")
                l.daysLeft != null -> if (en) "${Today.grams(l.remaining, true)} left, empty ${Today.leftText(l.daysLeft, true)} at your current usage."
                    else "Nog ${Today.grams(l.remaining)}, bij je huidige verbruik ${Today.leftText(l.daysLeft)} op."
                else -> if (en) "${Today.grams(l.remaining, true)} left." else "Nog ${Today.grams(l.remaining)}."
            })
            .setAutoCancel(true)
            .setGroup(CH_STOCK)
            .setContentIntent(open(context, null, "/f/${android.net.Uri.encode(l.id)}", 20000 + req))
            .addAction(Notification.Action.Builder(null, t(context, "Voorraad", "Stock"), open(context, "stock", null, 40000 + req)).build())
            .addAction(Notification.Action.Builder(null, t(context, "Openen", "Open"), open(context, null, "/f/${android.net.Uri.encode(l.id)}", 20000 + req)).build())
        Today.argb(l.color)?.let { b.setColor(it) }
        return b.build()
    }

    private fun stockSummary(context: Context, list: List<Today.Low>): Notification {
        val style = Notification.InboxStyle()
        val en = Lang.en(context)
        list.take(6).forEach { style.addLine("${it.id} ${it.name} · ${if (it.empty) t(context, "op", "out") else Today.grams(it.remaining, en)}") }
        if (list.size > 6) style.setSummaryText(t(context, "en nog ${list.size - 6}", "and ${list.size - 6} more"))
        return base(context, CH_STOCK)
            .setSubText(t(context, "Voorraad", "Stock"))
            .setContentTitle(t(context, "${list.size} filamenten bijna op of op", "${list.size} filaments running low or out"))
            .setContentText(list.joinToString(", ") { it.id })
            .setStyle(style)
            .setAutoCancel(true)
            .setContentIntent(open(context, "stock", null, 12))
            .build()
    }

    fun backup(context: Context, problem: String, origin: String?): Notification {
        val (title, detail) = Today.splitProblem(Lang.server(context, problem))
        val check = t(context, "Controleer de back-ups (menu Import / export).", "Check the backups (menu Import / export).")
        val action = PendingIntent.getBroadcast(context, 13,
            Intent(context, ActionReceiver::class.java).setAction(ActionReceiver.BACKUP).putExtra("origin", origin),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return base(context, CH_SERVER)
            .setSubText(t(context, "Back-up", "Backup"))
            .setContentTitle(title)
            .setContentText(detail ?: check)
            .setStyle(Notification.BigTextStyle().bigText(detail ?: check))
            .setContentIntent(open(context, null, null, 14))
            .addAction(Notification.Action.Builder(null, t(context, "Nu back-uppen", "Back up now"), action).build())
            .build()
    }

    /** Uitkomst van "Nu back-uppen" in dezelfde melding. */
    fun backupResult(context: Context, ok: Boolean, text: String) {
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        nm.notify(ID_BACKUP, base(context, CH_SERVER)
            .setSubText(t(context, "Back-up", "Backup"))
            .setContentTitle(if (ok) t(context, "Back-up gemaakt", "Backup made") else t(context, "Back-up mislukt", "Backup failed"))
            .setContentText(Lang.server(context, text))
            .setAutoCancel(true)
            .apply { if (ok) setTimeoutAfter(60_000) }
            .setContentIntent(open(context, null, null, 14))
            .build())
    }

    /** Back-up bezig: zelfde melding, zonder knop. */
    fun backupBusy(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        nm.notify(ID_BACKUP, base(context, CH_SERVER)
            .setSubText(t(context, "Back-up", "Backup"))
            .setContentTitle(t(context, "Back-up maken…", "Making backup…"))
            .setProgress(0, 0, true)
            .setOngoing(true)
            .build())
    }

    /** Opent de app op ?open=… (today, stock, scan, search) of op een pad van de server (/f/F014). */
    fun open(context: Context, what: String?, path: String?, request: Int): PendingIntent {
        val intent = MainActivity.openIntent(context, what, path)
        return PendingIntent.getActivity(context, request, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    fun canPost(context: Context): Boolean =
        Build.VERSION.SDK_INT < 33 || context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) == android.content.pm.PackageManager.PERMISSION_GRANTED
}
