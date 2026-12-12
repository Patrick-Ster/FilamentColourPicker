package nl.filamentwiel.core.api

/** Routes zoals FastAPI: "/api/filaments/{fid}", "/api/slicer/script.{kind}". Eerste match wint. */
class Router {
    private class Route(val method: String, val pattern: String, val regex: Regex, val names: List<String>, val handler: (ApiRequest) -> ApiResponse)

    private val routes = mutableListOf<Route>()

    fun add(method: String, pattern: String, handler: (ApiRequest) -> ApiResponse) {
        val names = mutableListOf<String>()
        val rx = StringBuilder("^")
        var i = 0
        while (i < pattern.length) {
            val c = pattern[i]
            if (c == '{') {
                val end = pattern.indexOf('}', i)
                names += pattern.substring(i + 1, end)
                rx.append("([^/]+?)")
                i = end + 1
            } else {
                rx.append(Regex.escape(c.toString()))
                i++
            }
        }
        rx.append('$')
        routes += Route(method, pattern, Regex(rx.toString()), names, handler)
    }

    fun get(pattern: String, h: (ApiRequest) -> ApiResponse) = add("GET", pattern, h)
    fun post(pattern: String, h: (ApiRequest) -> ApiResponse) = add("POST", pattern, h)
    fun put(pattern: String, h: (ApiRequest) -> ApiResponse) = add("PUT", pattern, h)
    fun delete(pattern: String, h: (ApiRequest) -> ApiResponse) = add("DELETE", pattern, h)

    /** 404 als geen pad past, 405 als het pad wel past maar de methode niet (zoals Starlette). */
    fun dispatch(req: ApiRequest): ApiResponse {
        var pathMatched = false
        for (r in routes) {
            val m = r.regex.matchEntire(req.path) ?: continue
            pathMatched = true
            if (r.method != req.method && !(req.method == "HEAD" && r.method == "GET")) continue
            req.params = r.names.zip(m.groupValues.drop(1)).toMap()
            return r.handler(req)
        }
        throw if (pathMatched) ApiError(405, "Method Not Allowed") else ApiError(404, "Not Found")
    }
}
