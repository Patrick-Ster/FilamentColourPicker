package nl.filamentwiel.app

import android.app.Activity
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning

/**
 * QR-code scannen met de scanner van Google Play-services (geen camerarechten nodig: Play-services
 * toont zelf het camerabeeld). Werkt niet op toestellen zonder Google Play-services; dan komt er een
 * foutmelding terug.
 */
object QrScanner {
    fun scan(activity: Activity, onResult: (text: String?, error: String?) -> Unit) {
        val options = GmsBarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
        try {
            GmsBarcodeScanning.getClient(activity, options).startScan()
                .addOnSuccessListener { code -> onResult(code.rawValue, null) }
                .addOnCanceledListener { onResult(null, null) }
                .addOnFailureListener { e -> onResult(null, e.message ?: "Scannen mislukt") }
        } catch (e: Exception) {
            onResult(null, "Scanner niet beschikbaar (Google Play-services nodig): ${e.message}")
        }
    }
}
