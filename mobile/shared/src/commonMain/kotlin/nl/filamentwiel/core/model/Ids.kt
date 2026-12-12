package nl.filamentwiel.core.model

/** Sample-ID's: F001 … F999 (zoals app/models.py). */
object Ids {
    private val LOOSE = Regex("""^[Ff]\s*0*(\d{1,3})$""")

    /** "f12", "F12", "F012", " f 012 " → "F012"; null als het geen ID is. */
    fun normalize(value: String): String? {
        val m = LOOSE.matchEntire(value.trim()) ?: return null
        val n = m.groupValues[1].toInt()
        if (n < 0 || n > 999) return null
        return format(n)
    }

    fun format(n: Int): String = "F" + n.toString().padStart(3, '0')
}
