package nl.filamentwiel.core.api

import nl.filamentwiel.core.db.Sql
import nl.filamentwiel.core.model.Ids

/** Instellingen die op de server uit omgevingsvariabelen komen; in de app uit de app-instellingen. */
data class Settings(
    val appVersion: String,
    val lowStock: Int = 150,
    val defaultNozzle: String = "0.4",
    val dryDays: Map<String, Int> = DEFAULT_DRY_DAYS,
) {
    companion object {
        val DEFAULT_DRY_DAYS: Map<String, Int> = linkedMapOf(
            "PA" to 7, "PA-CF" to 7, "PVA" to 7,
            "TPU" to 14, "PC" to 14,
            "PETG" to 30, "PETG-CF" to 30, "PET" to 30, "ASA" to 45, "ABS" to 45, "HIPS" to 45,
            "PLA" to 90, "PLA-CF" to 60,
        )
    }
}

/**
 * De API van de server (app/main.py), maar dan lokaal op de telefoon: dezelfde paden, dezelfde JSON en
 * dezelfde foutteksten, zodat de webapp niet merkt of hij met de server of met de app praat.
 * Thread-veilig doordat elke aanroep in één databasetransactie loopt; de platformlaag roept [handle]
 * aan vanaf één achtergrondthread.
 */
class LocalApi(private val db: Sql, private val settings: Settings) {
    private val router = Router().apply { routes() }

    fun handle(req: ApiRequest): ApiResponse = try {
        db.transaction { router.dispatch(req) }
    } catch (e: ApiError) {
        ApiResponse.json(obj("detail" to e.detail), e.status)
    } catch (e: Exception) {
        ApiResponse.json(obj("detail" to "Interne fout: ${e.message ?: e::class.simpleName}"), 500)
    }

    private fun Router.routes() {
        get("/api/session") {
            ApiResponse.json(obj(
                "user" to null, "version" to settings.appVersion, "build" to null,
                "default_nozzle" to settings.defaultNozzle, "dry_days" to settings.dryDays,
                "mode" to "local",
            ))
        }
        get("/healthz") { ApiResponse.json(obj("status" to "ok", "version" to settings.appVersion)) }
        get("/api/next-id") { ApiResponse.json(obj("id" to nextId())) }
    }

    /** Hoogste nummer + 1 (ook gearchiveerde tellen mee), zodat een ID niet opnieuw wordt uitgegeven. */
    internal fun nextId(): String {
        val max = (db.scalar("SELECT MAX(CAST(substr(id, 2) AS INTEGER)) FROM filaments") as? Number)?.toInt() ?: 0
        val n = max + 1
        if (n > 999) throw ApiError(409, "Alle ID's tot F999 zijn in gebruik")
        return Ids.format(n)
    }
}
