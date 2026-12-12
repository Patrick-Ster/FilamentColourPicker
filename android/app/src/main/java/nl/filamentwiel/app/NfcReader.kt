package nl.filamentwiel.app

import android.app.Activity
import android.nfc.NdefMessage
import android.nfc.NdefRecord
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.nfc.tech.MifareClassic
import android.nfc.tech.Ndef
import android.nfc.tech.NdefFormatable
import android.os.Bundle
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/**
 * Leest tags zolang de app op de voorgrond staat (reader mode: geen andere app springt open).
 *
 * Per tag gaat er één JSON-object naar de webapp (zie app/static/android.js):
 *   uid           hex, hoofdletters, zonder scheidingstekens (zoals de server)
 *   serialNumber  zoals Web NFC: "04:a3:…"
 *   records       NDEF-records: recordType, mediaType, data (base64)
 *   blocks        alleen bij een Bambu-spooltag: {"1": "32 hex", …} voor POST /api/scan
 *
 * Bambu-tags zijn MIFARE Classic; niet elke telefoon kan die lezen (vooral telefoons met een
 * NFC-chip van NXP wel). Kan het niet, dan gaat alleen het UID mee.
 */
class NfcReader(
    private val activity: Activity,
    private val onTag: (JSONObject) -> Unit,
    private val onWritten: (id: Int, error: String?) -> Unit,
) : NfcAdapter.ReaderCallback {
    private val adapter: NfcAdapter? = NfcAdapter.getDefaultAdapter(activity)

    @Volatile private var pendingWrite: Pair<Int, String>? = null

    fun state(): String = when {
        adapter == null -> "none"
        !adapter.isEnabled -> "off"
        else -> "on"
    }

    fun enable() {
        val a = adapter ?: return
        if (!a.isEnabled) return
        val flags = NfcAdapter.FLAG_READER_NFC_A or NfcAdapter.FLAG_READER_NFC_B or
            NfcAdapter.FLAG_READER_NFC_F or NfcAdapter.FLAG_READER_NFC_V
        val extras = Bundle().apply { putInt(NfcAdapter.EXTRA_READER_PRESENCE_CHECK_DELAY, 300) }
        try {
            a.enableReaderMode(activity, this, flags, extras)
        } catch (e: Exception) {
            // Kan mislukken als de activity net niet meer op de voorgrond staat.
        }
    }

    fun disable() {
        try {
            adapter?.disableReaderMode(activity)
        } catch (e: Exception) {
        }
    }

    fun requestWrite(id: Int, url: String) {
        pendingWrite?.let { onWritten(it.first, "Vervangen door een nieuwe opdracht") }
        pendingWrite = id to url
    }

    fun cancelWrite(id: Int) {
        if (pendingWrite?.first == id) pendingWrite = null
    }

    override fun onTagDiscovered(tag: Tag) {
        val write = pendingWrite
        if (write != null) {
            pendingWrite = null
            onWritten(write.first, writeUrl(tag, write.second))
            return
        }
        onTag(read(tag))
    }

    private fun writeUrl(tag: Tag, url: String): String? {
        val message = NdefMessage(arrayOf(NdefRecord.createUri(url)))
        try {
            Ndef.get(tag)?.let { ndef ->
                ndef.connect()
                ndef.use {
                    if (!it.isWritable) return "Deze tag is beveiligd tegen schrijven"
                    if (it.maxSize < message.byteArrayLength) return "De link past niet op deze tag"
                    it.writeNdefMessage(message)
                }
                return null
            }
            NdefFormatable.get(tag)?.let { f ->
                f.connect()
                f.use { it.format(message) }
                return null
            }
            return "Op dit soort tag kan de app geen link schrijven"
        } catch (e: Exception) {
            return "Schrijven mislukt: houd de tag stil tegen de telefoon (${e.message ?: e.javaClass.simpleName})"
        }
    }

    private fun read(tag: Tag): JSONObject {
        val id = tag.id ?: ByteArray(0)
        val out = JSONObject()
            .put("uid", BambuKeys.toHex(id))
            .put("serialNumber", id.joinToString(":") { "%02x".format(it.toInt() and 0xFF) })
            .put("techs", JSONArray(tag.techList.map { it.substringAfterLast('.') }))
        val records = JSONArray()
        try {
            Ndef.get(tag)?.cachedNdefMessage?.records?.forEach { records.put(record(it)) }
        } catch (e: Exception) {
        }
        out.put("records", records)
        readBambu(tag, id)?.let { out.put("blocks", it) }
        return out
    }

    /** Sectoren 0–4 met de afgeleide sleutels. Null als het geen (leesbare) Bambu-tag is. */
    private fun readBambu(tag: Tag, uid: ByteArray): JSONObject? {
        val mfc = try { MifareClassic.get(tag) } catch (e: Exception) { null } ?: return null
        if (uid.size != 4) return null
        val keys = BambuKeys.keys(uid)
        val blocks = JSONObject()
        try {
            mfc.connect()
            mfc.use {
                for (sector in 0..4) {
                    if (!it.authenticateSectorWithKeyA(sector, keys[sector])) {
                        if (sector == 0) return null // andere sleutels: geen Bambu-tag
                        continue
                    }
                    val first = it.sectorToBlock(sector)
                    for (b in first until first + 3) {
                        if (b in BambuKeys.BLOCKS) blocks.put(b.toString(), BambuKeys.toHex(it.readBlock(b)))
                    }
                }
            }
        } catch (e: Exception) {
            if (blocks.length() == 0) return null
        }
        return blocks.takeIf { it.length() > 0 }
    }

    private fun record(r: NdefRecord): JSONObject {
        val o = JSONObject()
        val type = String(r.type, Charsets.US_ASCII)
        fun b64(b: ByteArray) = Base64.encodeToString(b, Base64.NO_WRAP)
        when {
            r.tnf == NdefRecord.TNF_WELL_KNOWN && r.type.contentEquals(NdefRecord.RTD_URI) ||
                r.tnf == NdefRecord.TNF_ABSOLUTE_URI -> {
                o.put("recordType", if (r.tnf == NdefRecord.TNF_ABSOLUTE_URI) "absolute-url" else "url")
                o.put("data", b64((r.toUri()?.toString() ?: "").toByteArray(Charsets.UTF_8)))
            }
            r.tnf == NdefRecord.TNF_WELL_KNOWN && r.type.contentEquals(NdefRecord.RTD_TEXT) -> {
                val p = r.payload
                val status = if (p.isNotEmpty()) p[0].toInt() else 0
                val langLen = status and 0x3F
                val utf16 = status and 0x80 != 0
                val text = if (p.size > 1 + langLen) p.copyOfRange(1 + langLen, p.size) else ByteArray(0)
                o.put("recordType", "text")
                o.put("lang", String(p, 1, minOf(langLen, maxOf(p.size - 1, 0)), Charsets.US_ASCII))
                o.put("encoding", if (utf16) "utf-16" else "utf-8")
                o.put("data", b64(text))
            }
            r.tnf == NdefRecord.TNF_MIME_MEDIA -> {
                o.put("recordType", "mime").put("mediaType", type).put("data", b64(r.payload))
            }
            r.tnf == NdefRecord.TNF_EXTERNAL_TYPE -> o.put("recordType", type).put("data", b64(r.payload))
            r.tnf == NdefRecord.TNF_EMPTY -> o.put("recordType", "empty").put("data", "")
            else -> o.put("recordType", "unknown").put("data", b64(r.payload))
        }
        if (r.id.isNotEmpty()) o.put("id", String(r.id, Charsets.UTF_8))
        return o
    }
}
