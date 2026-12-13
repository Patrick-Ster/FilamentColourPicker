package nl.filamentwiel.app

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.view.View
import android.widget.RemoteViews
import java.text.DateFormat
import java.util.Date

/**
 * Widget 4×2: de print die nu loopt (naam, printer, voortgang, resterende tijd), hoeveel filamenten
 * bijna op zijn (met hun kleuren) en een knop "Spoel scannen". Toont de laatst opgehaalde stand uit
 * [Sync]; ophalen gebeurt in [SyncJob].
 */
class FilamentWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        manager.updateAppWidget(ids, views(context))
        SyncJob.schedule(context)
        SyncJob.once(context)
    }

    override fun onEnabled(context: Context) {
        SyncJob.schedule(context)
    }

    companion object {
        private val DOTS = intArrayOf(R.id.low_dot1, R.id.low_dot2, R.id.low_dot3, R.id.low_dot4, R.id.low_dot5)

        fun refresh(context: Context) {
            val manager = AppWidgetManager.getInstance(context) ?: return
            val ids = manager.getAppWidgetIds(ComponentName(context, FilamentWidget::class.java))
            if (ids.isNotEmpty()) manager.updateAppWidget(ids, views(context))
        }

        fun views(context: Context): RemoteViews {
            val v = RemoteViews(context.packageName, R.layout.widget)
            val now = System.currentTimeMillis()
            v.setOnClickPendingIntent(R.id.widget_root, Notifier.open(context, "today", null, 30))
            v.setOnClickPendingIntent(R.id.scan, Notifier.open(context, "scan", null, 31))
            v.setOnClickPendingIntent(R.id.low_row, Notifier.open(context, "stock", null, 32))

            if (ServerConfig(context).needsSetup) {
                v.setTextViewText(R.id.job_title, Lang.t(context, "Nog geen server gekozen", "No server chosen yet"))
                v.setTextViewText(R.id.job_time, "")
                v.setViewVisibility(R.id.job_dot, View.GONE)
                v.setViewVisibility(R.id.job_progress, View.INVISIBLE)
                v.setTextViewText(R.id.low_text, Lang.t(context, "Open de app om te verbinden", "Open the app to connect"))
                DOTS.forEach { v.setViewVisibility(it, View.GONE) }
                v.setTextViewText(R.id.updated, "")
                return v
            }

            val s = Sync.snapshot(context)
            val error = Sync.error(context)

            // print
            val job = s?.job
            if (job == null) {
                v.setTextViewText(R.id.job_title, if (s == null) Lang.t(context, "Nog niet opgehaald", "Not fetched yet") else Lang.t(context, "Geen print bezig", "No print running"))
                v.setTextViewText(R.id.job_time, "")
                v.setViewVisibility(R.id.job_dot, View.GONE)
                v.setViewVisibility(R.id.job_progress, View.INVISIBLE)
            } else {
                val pct = job.percent(now)
                val title = listOfNotNull(job.printer ?: job.name, pct?.let { "$it %" }).joinToString(" · ")
                v.setTextViewText(R.id.job_title, title)
                v.setTextViewText(R.id.job_time, job.remainingMs(now)?.let { if (it > 0) Today.clock(it) else Lang.t(context, "klaar?", "done?") } ?: "")
                val color = Today.argb(job.color)
                if (color != null) {
                    v.setViewVisibility(R.id.job_dot, View.VISIBLE)
                    v.setInt(R.id.job_dot, "setColorFilter", color)
                } else v.setViewVisibility(R.id.job_dot, View.GONE)
                v.setViewVisibility(R.id.job_progress, View.VISIBLE)
                if (pct != null) v.setProgressBar(R.id.job_progress, 100, pct, false)
                else v.setProgressBar(R.id.job_progress, 0, 0, true)
                v.setContentDescription(R.id.job_title, "${job.name}, $title")
            }

            // voorraad
            val low = s?.low.orEmpty()
            v.setTextViewText(R.id.low_text, when {
                s == null -> ""
                low.isEmpty() -> Lang.t(context, "Alles op voorraad", "Everything in stock")
                else -> Lang.t(context, "${low.size} bijna op of op", "${low.size} running low or out")
            })
            DOTS.forEachIndexed { i, id ->
                val c = low.getOrNull(i)?.let { Today.argb(it.color) ?: 0xFF888888.toInt() }
                if (c == null) v.setViewVisibility(id, View.GONE)
                else {
                    v.setViewVisibility(id, View.VISIBLE)
                    v.setInt(id, "setColorFilter", c)
                }
            }

            // stand
            v.setTextViewText(R.id.updated, when {
                error != null -> Lang.server(context, error)
                s != null -> DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(s.at))
                else -> ""
            })
            return v
        }
    }
}
