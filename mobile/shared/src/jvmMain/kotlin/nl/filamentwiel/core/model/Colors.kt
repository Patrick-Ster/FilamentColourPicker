package nl.filamentwiel.core.model

import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/** Port van app/colors.py: hex → HSL, wielvolgorde en kleurverschil (CIEDE2000). */
object Colors {
    private val HEX = Regex("^#[0-9A-Fa-f]{6}$")
    private val HEX3 = Regex("^#[0-9A-Fa-f]{3}$")
    const val NEUTRAL_SATURATION = 0.15
    const val NEAR_BLACK = 0.10
    const val NEAR_WHITE = 0.95

    class InvalidHex(value: String) : IllegalArgumentException("Ongeldige hexkleur: " + nl.filamentwiel.core.Py.reprAny(value))

    /** '1a1a1a', '#1a1a1a' en '#1AA' → '#1A1A1A'. */
    fun normalizeHex(value: String): String {
        var v = value.trim()
        if (!v.startsWith("#")) v = "#$v"
        if (HEX3.matches(v)) v = "#" + v.substring(1).map { "$it$it" }.joinToString("")
        if (!HEX.matches(v)) throw InvalidHex(value)
        return v.uppercase()
    }

    /** (hue 0–360, saturatie 0–1, lichtheid 0–1), zoals colorsys.rgb_to_hls. */
    fun hsl(value: String): Triple<Double, Double, Double> {
        val v = normalizeHex(value)
        val r = v.substring(1, 3).toInt(16) / 255.0
        val g = v.substring(3, 5).toInt(16) / 255.0
        val b = v.substring(5, 7).toInt(16) / 255.0
        val maxc = maxOf(r, g, b)
        val minc = minOf(r, g, b)
        val sumc = maxc + minc
        val rangec = maxc - minc
        val l = sumc / 2.0
        if (minc == maxc) return Triple(0.0, 0.0, l)
        val s = if (l <= 0.5) rangec / sumc else rangec / (2.0 - maxc - minc)
        val rc = (maxc - r) / rangec
        val gc = (maxc - g) / rangec
        val bc = (maxc - b) / rangec
        var h = when (maxc) { r -> bc - gc; g -> 2.0 + rc - bc; else -> 4.0 + gc - rc }
        h = ((h / 6.0) % 1.0).let { if (it < 0) it + 1.0 else it }
        return Triple(h * 360.0, s, l)
    }

    fun isNeutral(value: String): Boolean {
        val (_, s, l) = hsl(value)
        return s < NEUTRAL_SATURATION || l < NEAR_BLACK || l > NEAR_WHITE
    }

    /** Sorteersleutel: eerst kleuren op tint, daarna neutralen licht → donker. */
    fun wheelKey(value: String): Triple<Int, Double, Double> {
        val (h, s, l) = hsl(value)
        if (s < NEUTRAL_SATURATION || l < NEAR_BLACK || l > NEAR_WHITE) return Triple(1, -l, 0.0)
        return Triple(0, h, l)
    }

    val wheelOrder: Comparator<Triple<Int, Double, Double>> =
        compareBy<Triple<Int, Double, Double>> { it.first }.thenBy { it.second }.thenBy { it.third }

    private fun lin(c: Double) = if (c <= 0.04045) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4)

    fun lab(value: String): DoubleArray {
        val h = normalizeHex(value).substring(1)
        val r = lin(h.substring(0, 2).toInt(16) / 255.0)
        val g = lin(h.substring(2, 4).toInt(16) / 255.0)
        val b = lin(h.substring(4, 6).toInt(16) / 255.0)
        val x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047
        val y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b
        val z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883
        fun f(t: Double) = if (t > 216.0 / 24389) t.pow(1.0 / 3) else (24389.0 / 27 * t + 16) / 116
        val fx = f(x); val fy = f(y); val fz = f(z)
        return doubleArrayOf(116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz))
    }

    private fun deg(r: Double) = Math.toDegrees(r)
    private fun rad(d: Double) = Math.toRadians(d)
    private fun pmod(a: Double, m: Double) = ((a % m) + m) % m

    fun deltaE(lab1: DoubleArray, lab2: DoubleArray): Double {
        val (L1, a1, b1) = Triple(lab1[0], lab1[1], lab1[2])
        val (L2, a2, b2) = Triple(lab2[0], lab2[1], lab2[2])
        val c1 = hypot(a1, b1); val c2 = hypot(a2, b2)
        val cbar = (c1 + c2) / 2
        val g = 0.5 * (1 - sqrt(cbar.pow(7) / (cbar.pow(7) + 25.0.pow(7))))
        val a1p = (1 + g) * a1; val a2p = (1 + g) * a2
        val c1p = hypot(a1p, b1); val c2p = hypot(a2p, b2)
        val h1p = if (c1p != 0.0) pmod(deg(atan2(b1, a1p)), 360.0) else 0.0
        val h2p = if (c2p != 0.0) pmod(deg(atan2(b2, a2p)), 360.0) else 0.0
        val dLp = L2 - L1
        val dCp = c2p - c1p
        val dhp = when {
            c1p * c2p == 0.0 -> 0.0
            abs(h2p - h1p) <= 180 -> h2p - h1p
            h2p - h1p > 180 -> h2p - h1p - 360
            else -> h2p - h1p + 360
        }
        val dHp = 2 * sqrt(c1p * c2p) * sin(rad(dhp / 2))
        val Lbar = (L1 + L2) / 2
        val cbarp = (c1p + c2p) / 2
        val hbarp = when {
            c1p * c2p == 0.0 -> h1p + h2p
            abs(h1p - h2p) <= 180 -> (h1p + h2p) / 2
            h1p + h2p < 360 -> (h1p + h2p + 360) / 2
            else -> (h1p + h2p - 360) / 2
        }
        val t = 1 - 0.17 * cos(rad(hbarp - 30)) + 0.24 * cos(rad(2 * hbarp)) + 0.32 * cos(rad(3 * hbarp + 6)) - 0.20 * cos(rad(4 * hbarp - 63))
        val dTheta = 30 * exp(-((hbarp - 275) / 25).pow(2))
        val rc = 2 * sqrt(cbarp.pow(7) / (cbarp.pow(7) + 25.0.pow(7)))
        val sl = 1 + 0.015 * (Lbar - 50).pow(2) / sqrt(20 + (Lbar - 50).pow(2))
        val sc = 1 + 0.045 * cbarp
        val sh = 1 + 0.015 * cbarp * t
        val rt = -sin(rad(2 * dTheta)) * rc
        return sqrt((dLp / sl).pow(2) + (dCp / sc).pow(2) + (dHp / sh).pow(2) + rt * (dCp / sc) * (dHp / sh))
    }

    fun distance(a: String, b: String): Double = deltaE(lab(a), lab(b))

    fun matchLabel(de: Double): String = when {
        de < 2 -> "vrijwel gelijk"
        de < 5 -> "dichtbij"
        de < 10 -> "verwant"
        else -> "andere kleur"
    }
}
