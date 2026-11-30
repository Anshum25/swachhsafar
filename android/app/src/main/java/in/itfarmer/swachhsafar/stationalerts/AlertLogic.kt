// Kotlin reserves `in`, so the first segment of the package name has to be written escaped.
package `in`.itfarmer.swachhsafar.stationalerts

import org.json.JSONObject
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * One station alert as src/services/stationAlerts.js planAlerts() builds it. The JS side decides which alerts
 * exist; this side only decides when each fires. The rules below mirror stationAlerts.js (onFix, fallbackDue,
 * watching); keep the two in step.
 */
data class Alert(
    val id: String,
    val title: String,
    val body: String,
    val url: String,
    val prevName: String,
    val stationName: String,
    val latitude: Double?,
    val longitude: Double?,
    val radiusM: Double,
    val trigger: String,       // "arrive" | "depart"
    val fallbackAt: Long?,     // epoch ms of the previous halt's planned time, or null
    val watchFrom: Long,
    val watchUntil: Long,
) {
    companion object {
        fun from(o: JSONObject) = Alert(
            id = o.getString("id"),
            title = o.optString("title"),
            body = o.optString("body"),
            url = o.optString("url"),
            prevName = o.optString("prevName"),
            stationName = o.optString("stationName"),
            latitude = if (o.isNull("latitude")) null else o.getDouble("latitude"),
            longitude = if (o.isNull("longitude")) null else o.getDouble("longitude"),
            radiusM = o.optDouble("radiusM", AlertLogic.DEFAULT_RADIUS_M),
            trigger = o.optString("trigger", "arrive"),
            fallbackAt = if (o.isNull("fallbackAt") || !o.has("fallbackAt")) null else o.getLong("fallbackAt"),
            watchFrom = o.getLong("watchFrom"),
            watchUntil = o.getLong("watchUntil"),
        )
    }

    val hasPlace get() = latitude != null && longitude != null
}

object AlertLogic {
    const val DEFAULT_RADIUS_M = 2000.0
    const val MAX_FIX_ACCURACY_M = 1500.0
    const val GPS_STALE_MS = 10 * 60_000L

    fun metres(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
        val rad = Math.PI / 180
        val dp = (lat2 - lat1) * rad
        val dl = (lon2 - lon1) * rad
        val h = sin(dp / 2) * sin(dp / 2) + cos(lat1 * rad) * cos(lat2 * rad) * sin(dl / 2) * sin(dl / 2)
        return 2 * 6_371_000.0 * asin(min(1.0, sqrt(h)))
    }

    fun watching(a: Alert, now: Long) = a.hasPlace && now >= a.watchFrom && now <= a.watchUntil

    /** (fire, seenInside after this fix). */
    fun onFix(a: Alert, seenInside: Boolean, lat: Double, lon: Double, accuracy: Float?): Pair<Boolean, Boolean> {
        if (!a.hasPlace || (accuracy != null && accuracy > MAX_FIX_ACCURACY_M)) return false to seenInside
        val inside = metres(a.latitude!!, a.longitude!!, lat, lon) <= a.radiusM
        if (a.trigger == "arrive") return inside to (seenInside || inside)
        if (inside) return false to true
        return seenInside to seenInside
    }

    fun fallbackDue(a: Alert, lastFixAt: Long?, now: Long): Boolean {
        val at = a.fallbackAt ?: return false
        if (now < at || now > a.watchUntil) return false
        if (!a.hasPlace) return true
        return lastFixAt == null || now - lastFixAt > GPS_STALE_MS
    }

    fun live(alerts: List<Alert>, fired: Set<String>, now: Long) = alerts.filter { it.id !in fired && now <= it.watchUntil }

    /** When something may next change for these alerts: a window opening, a fallback time, a GPS-staleness check. */
    fun nextWake(alerts: List<Alert>, fired: Set<String>, lastFixAt: Long?, now: Long): Long? {
        val times = mutableListOf<Long>()
        for (a in live(alerts, fired, now)) {
            if (a.hasPlace && a.watchFrom > now) times += a.watchFrom
            val at = a.fallbackAt
            if (at != null && at > now) times += at
            else if (at != null && a.hasPlace) times += maxOf(now + 60_000L, (lastFixAt ?: now) + GPS_STALE_MS + 1_000L)
            times += a.watchUntil + 1_000L
        }
        return times.filter { it > now }.minOrNull()
    }
}
