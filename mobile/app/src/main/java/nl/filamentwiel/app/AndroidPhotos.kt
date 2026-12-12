package nl.filamentwiel.app

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.media.ExifInterface
import nl.filamentwiel.core.api.PhotoError
import nl.filamentwiel.core.api.PhotoProcessor
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream

/**
 * Foto's zoals app/photos.py op de server: draaien volgens EXIF, verkleinen tot max. 1200 px,
 * transparantie op wit, opslaan als JPEG kwaliteit 85 zonder EXIF (dus ook zonder GPS).
 */
object AndroidPhotos : PhotoProcessor {
    private const val MAX_SIDE = 1200
    private const val MAX_UPLOAD_BYTES = 20 * 1024 * 1024
    private const val QUALITY = 85
    private const val MAX_PIXELS = 60_000_000L
    private const val BAD = "Onbekend of beschadigd afbeeldingsbestand (gebruik JPEG, PNG of WebP)"

    override fun process(data: ByteArray): ByteArray {
        if (data.size > MAX_UPLOAD_BYTES) throw PhotoError("Foto is groter dan 20 MB")
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
        val w0 = bounds.outWidth
        val h0 = bounds.outHeight
        if (w0 <= 0 || h0 <= 0) throw PhotoError(BAD)
        if (w0.toLong() * h0 > MAX_PIXELS) throw PhotoError(BAD)

        // Eerst grof verkleinen bij het decoderen (machten van 2), daarna precies schalen.
        var sample = 1
        while (maxOf(w0, h0) / (sample * 2) >= MAX_SIDE) sample *= 2
        val decoded = BitmapFactory.decodeByteArray(data, 0, data.size, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: throw PhotoError(BAD)

        val matrix = Matrix()
        when (orientation(data)) {
            ExifInterface.ORIENTATION_ROTATE_90 -> matrix.postRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180 -> matrix.postRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270 -> matrix.postRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.postScale(-1f, 1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.postScale(1f, -1f)
            ExifInterface.ORIENTATION_TRANSPOSE -> { matrix.postRotate(90f); matrix.postScale(-1f, 1f) }
            ExifInterface.ORIENTATION_TRANSVERSE -> { matrix.postRotate(270f); matrix.postScale(-1f, 1f) }
        }
        val longest = maxOf(decoded.width, decoded.height)
        if (longest > MAX_SIDE) {
            val f = MAX_SIDE.toFloat() / longest
            matrix.postScale(f, f)
        }
        val transformed = if (matrix.isIdentity) decoded
            else Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, matrix, true)

        // JPEG kent geen transparantie: op een witte achtergrond (Android zou zwart nemen).
        val out = Bitmap.createBitmap(transformed.width, transformed.height, Bitmap.Config.ARGB_8888)
        Canvas(out).apply {
            drawColor(Color.WHITE)
            drawBitmap(transformed, 0f, 0f, null)
        }
        val bytes = ByteArrayOutputStream()
        out.compress(Bitmap.CompressFormat.JPEG, QUALITY, bytes)
        if (transformed !== decoded) transformed.recycle()
        decoded.recycle()
        out.recycle()
        return bytes.toByteArray()
    }

    private fun orientation(data: ByteArray): Int = try {
        ExifInterface(ByteArrayInputStream(data)).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
    } catch (e: Exception) {
        ExifInterface.ORIENTATION_NORMAL
    }
}
