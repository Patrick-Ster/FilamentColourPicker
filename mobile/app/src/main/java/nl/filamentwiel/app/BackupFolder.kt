package nl.filamentwiel.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import org.json.JSONObject
import java.io.File

/**
 * Telefoon-modus: de back-ups (files/backups) ook naar een map naar keuze kopiëren, bv. een map die
 * Google Drive, Nextcloud of Syncthing synchroniseert, of een SD-kaart. De map kies je via het
 * systeemvenster (Storage Access Framework, ACTION_OPEN_DOCUMENT_TREE); de app bewaart de blijvende
 * toestemming. Kopiëren gebeurt na elke achtergrondronde (Sync, elk kwartier) en direct na het kiezen.
 *
 * Wat er gebeurt: back-ups die nog niet in de map staan, worden gekopieerd. Automatische back-ups die
 * in de app al zijn opgeruimd, worden ook in de map verwijderd, zodat de map niet volloopt.
 * Handmatige back-ups en andere bestanden in de map blijven altijd staan.
 */
object BackupFolder {
    private const val PREFS = "backup_folder"
    private val NAME = Regex("""^filament-wiel-\d{8}-\d{6}(?:-\d+)?-(auto|handmatig|voor-terugzetten|voor-import)\.zip$""")

    data class Plan(val copy: List<String>, val delete: List<String>)

    /** Zuivere logica (getest): wat moet erheen en wat mag weg, gegeven de namen hier en in de map. */
    fun plan(local: Collection<String>, remote: Collection<String>): Plan {
        val ours = local.filter { NAME.matches(it) }.toSet()
        val there = remote.toSet()
        val copy = ours.filter { it !in there }.sorted()
        val delete = there.filter { NAME.matchEntire(it)?.groupValues?.get(1) == "auto" && it !in ours }.sorted()
        return Plan(copy, delete)
    }

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun tree(context: Context): Uri? = prefs(context).getString("tree", null)?.let(Uri::parse)

    fun intent(): Intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)

    /** Uitkomst van het systeemvenster opslaan (met blijvende toestemming). */
    fun set(context: Context, tree: Uri) {
        val flags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        context.contentResolver.takePersistableUriPermission(tree, flags)
        tree(context)?.takeIf { it != tree }?.let { old ->
            try { context.contentResolver.releasePersistableUriPermission(old, flags) } catch (e: Exception) { }
        }
        prefs(context).edit().clear().putString("tree", tree.toString()).putString("name", displayName(context, tree)).apply()
    }

    fun clear(context: Context) {
        tree(context)?.let {
            try { context.contentResolver.releasePersistableUriPermission(it, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION) } catch (e: Exception) { }
        }
        prefs(context).edit().clear().apply()
    }

    /** Toestand voor het instellingenscherm (JSON): map, laatste keer, aantal, fout. */
    fun status(context: Context): String {
        val p = prefs(context)
        return JSONObject().apply {
            put("folder", p.getString("name", null) ?: JSONObject.NULL)
            put("last", if (p.contains("last")) p.getLong("last", 0) else JSONObject.NULL)
            put("copied", p.getInt("copied", 0))
            put("error", p.getString("error", null) ?: JSONObject.NULL)
        }.toString()
    }

    private fun displayName(context: Context, tree: Uri): String {
        val doc = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
        return try {
            context.contentResolver.query(doc, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0) else null
            }
        } catch (e: Exception) { null } ?: DocumentsContract.getTreeDocumentId(tree).substringAfterLast(':').ifEmpty { "map" }
    }

    private class Doc(val uri: Uri, val size: Long)

    /** Bestanden in de gekozen map: naam → document (met grootte; -1 als onbekend). */
    private fun children(context: Context, tree: Uri): Map<String, Doc> {
        val parent = DocumentsContract.getTreeDocumentId(tree)
        val list = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent)
        val cols = arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_SIZE)
        val out = LinkedHashMap<String, Doc>()
        context.contentResolver.query(list, cols, null, null, null)?.use {
            while (it.moveToNext()) out[it.getString(1)] = Doc(DocumentsContract.buildDocumentUriUsingTree(tree, it.getString(0)), if (it.isNull(2)) -1 else it.getLong(2))
        }
        return out
    }

    /** Eén ronde kopiëren. Blokkeert (niet op de UI-thread). Geeft het aantal gekopieerde bestanden. */
    @Synchronized
    fun sync(context: Context, backups: File = File(context.filesDir, "backups")): Int {
        val tree = tree(context) ?: return 0
        val p = prefs(context)
        return try {
            val all = children(context, tree)
            val local = backups.listFiles()?.filter { it.isFile }?.associateBy { it.name } ?: emptyMap()
            // Een kopie met een andere grootte (onderbroken kopie) telt als ontbrekend: weg en opnieuw.
            val broken = all.filter { (name, d) -> local[name]?.let { d.size >= 0 && d.size != it.length() } == true }
            for (d in broken.values) DocumentsContract.deleteDocument(context.contentResolver, d.uri)
            val there = all - broken.keys
            val plan = plan(local.keys, there.keys)
            val parent = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
            for (name in plan.copy) {
                val src = local.getValue(name)
                val doc = DocumentsContract.createDocument(context.contentResolver, parent, "application/zip", name)
                    ?: throw java.io.IOException("Kan geen bestand maken in de map")
                try {
                    context.contentResolver.openOutputStream(doc, "w")!!.use { out -> src.inputStream().use { it.copyTo(out) } }
                } catch (e: Exception) {
                    try { DocumentsContract.deleteDocument(context.contentResolver, doc) } catch (x: Exception) { }
                    throw e
                }
            }
            for (name in plan.delete) there[name]?.let { DocumentsContract.deleteDocument(context.contentResolver, it.uri) }
            p.edit().putLong("last", System.currentTimeMillis()).putInt("copied", p.getInt("copied", 0) + plan.copy.size).remove("error").apply()
            plan.copy.size
        } catch (e: SecurityException) {
            p.edit().putString("error", "Geen toegang meer tot de map; kies hem opnieuw").apply(); 0
        } catch (e: Exception) {
            p.edit().putString("error", e.message ?: e.javaClass.simpleName).apply(); 0
        }
    }
}
