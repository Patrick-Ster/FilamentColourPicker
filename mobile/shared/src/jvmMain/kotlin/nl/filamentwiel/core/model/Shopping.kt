package nl.filamentwiel.core.model

import nl.filamentwiel.core.Py
import nl.filamentwiel.core.api.Field
import nl.filamentwiel.core.api.Kind
import nl.filamentwiel.core.api.Model
import nl.filamentwiel.core.db.Sql
import java.time.LocalDate

/** Bestellijst; zelfde regels en uitvoer als app/shopping.py. */
object Shopping {
    val IN = Model(listOf(Field("ordered", Kind.BOOL), Field("manual", Kind.BOOL)), forbidExtra = true)

    private val RANK = mapOf("empty" to 0, "low" to 1, "soon" to 2, "manual" to 3)

    fun clearReceived(db: Sql) {
        db.exec("DELETE FROM shopping WHERE EXISTS (SELECT 1 FROM spools s WHERE s.filament_id = shopping.filament_id" +
            " AND s.created_at > COALESCE(shopping.ordered_at, shopping.created_at))")
    }

    fun purchases(db: Sql): Map<String, MutableMap<String, Any?>> {
        val out = LinkedHashMap<String, MutableMap<String, Any?>>()
        for (r in db.query("SELECT filament_id, price, shop, net_weight, created_at FROM spools" +
            " WHERE price IS NOT NULL AND net_weight > 0 ORDER BY created_at, id")) {
            val perKg = Py.money(r.double("price")!! * 1000 / r.long("net_weight")!!)
            val buy = linkedMapOf<String, Any?>("price" to r.double("price"), "shop" to r.string("shop"), "net_weight" to r.long("net_weight"),
                "price_per_kg" to perKg, "date" to r.string("created_at")!!.take(10))
            val p = out.getOrPut(r.string("filament_id")!!) { linkedMapOf("last" to null, "best" to null) }
            p["last"] = buy
            val best = p["best"] as Map<*, *>?
            if (best == null || perKg < best["price_per_kg"] as Double) p["best"] = buy
        }
        for (p in out.values) {
            val best = p["best"] as Map<*, *>
            val last = p["last"] as Map<*, *>
            if (best === last || (best["price_per_kg"] as Double) >= (last["price_per_kg"] as Double)) p["best"] = null
        }
        return out
    }

    fun list(db: Sql, low: Int, dryDays: Map<String, Int>, today: LocalDate): List<Map<String, Any?>> {
        clearReceived(db)
        val rows = db.query("SELECT * FROM shopping").associateBy { it.string("filament_id")!! }
        val auto = Stats.lowStock(db, low, dryDays, today).associateBy { it["filament_id"] as String }
        val ids = auto.keys + rows.filter { (it.value.long("manual") ?: 0L) == 1L }.keys
        if (ids.isEmpty()) return emptyList()
        val stock = Spools.stockMap(db, low, null, dryDays, today)
        val bought = purchases(db)
        val marks = ids.joinToString(",") { "?" }
        val out = mutableListOf<LinkedHashMap<String, Any?>>()
        for (f in db.query("SELECT id, brand, material, color_name, color_hex, archived FROM filaments WHERE id IN ($marks)", *ids.toTypedArray())) {
            val fid = f.string("id")!!
            val a = auto[fid]
            val st = stock[fid]
            val row = rows[fid]
            val p = bought[fid]
            out += linkedMapOf(
                "filament_id" to fid, "name" to "${f.string("brand")} ${f.string("material")} ${f.string("color_name")}", "brand" to f.string("brand"),
                "material" to f.string("material"), "color_name" to f.string("color_name"), "color_hex" to f.string("color_hex"),
                "state" to (a?.get("state") ?: "manual"), "manual" to ((row?.long("manual") ?: 0L) == 1L),
                "remaining" to st?.get("remaining"), "spools" to (st?.get("spools") ?: 0L),
                "days_left" to st?.get("days_left"),
                "ordered_at" to row?.string("ordered_at"),
                "last" to p?.get("last"), "best" to p?.get("best"),
            )
        }
        return out.sortedWith(compareBy(
            { it["ordered_at"] != null }, { RANK[it["state"]] }, { (it["remaining"] as Long?) ?: 1_000_000_000L }, { it["filament_id"] as String }))
    }

    fun mark(db: Sql, fid: String, ordered: Boolean?, manual: Boolean?, now: String) {
        val row = db.query("SELECT * FROM shopping WHERE filament_id = ?", fid).firstOrNull()
        val newManual = if (manual != null) (if (manual) 1L else 0L) else row?.long("manual") ?: 0L
        val oldOrdered = row?.string("ordered_at")
        val newOrdered = when (ordered) {
            null -> oldOrdered
            true -> oldOrdered ?: now
            false -> null
        }
        if (newManual == 0L && newOrdered == null) {
            db.exec("DELETE FROM shopping WHERE filament_id = ?", fid)
            return
        }
        db.exec("INSERT INTO shopping (filament_id, manual, ordered_at, created_at) VALUES (?, ?, ?, ?)" +
            " ON CONFLICT (filament_id) DO UPDATE SET manual = excluded.manual, ordered_at = excluded.ordered_at",
            fid, newManual, newOrdered, row?.string("created_at") ?: now)
    }

    fun asText(items: List<Map<String, Any?>>, today: LocalDate, en: Boolean = false): String {
        val todo = items.filter { it["ordered_at"] == null }
        val groups = LinkedHashMap<String, MutableList<Map<String, Any?>>>()
        for (x in todo) groups.getOrPut(((x["last"] as Map<*, *>?)?.get("shop") as String?) ?: "") { mutableListOf() } += x
        val lines = mutableListOf("${if (en) "Shopping list Filament wheel" else "Bestellijst Filament-wiel"} ($today)")
        for (shop in groups.keys.sortedWith(compareBy({ it == "" }, { it.lowercase() }))) {
            lines += ""
            lines += if (shop.isNotEmpty()) "$shop:" else if (en) "Shop unknown:" else "Winkel onbekend:"
            for (x in groups.getValue(shop)) {
                val last = x["last"] as Map<*, *>?
                val price = if (last == null) "" else String.format(java.util.Locale.ROOT, "%.2f", last["price"] as Double)
                val other = last != null && last["net_weight"] as Long != 1000L
                val extra = when {
                    last == null -> ""
                    en -> " — last € $price" + (if (other) " for ${last["net_weight"]} g" else "")
                    else -> " — laatst € ${price.replace(".", ",")}" + (if (other) " voor ${last["net_weight"]} g" else "")
                }
                lines += "- ${x["filament_id"]} ${x["name"]}$extra"
            }
        }
        if (todo.isEmpty()) { lines += ""; lines += if (en) "Nothing to order." else "Niets te bestellen." }
        return lines.joinToString("\n") + "\n"
    }
}
