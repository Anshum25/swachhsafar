package `in`.itfarmer.swachhsafar.stationalerts

import android.content.Context
import org.json.JSONArray

/**
 * What the alert engine keeps across process deaths and reboots: the planned alerts (as the JS side last sent
 * them), the ids already fired, the ids whose previous halt GPS has been inside (for "depart" alerts) and when
 * the last usable fix arrived. Plain SharedPreferences: nothing here is secret (station names and times).
 */
class AlertStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("swachh_station_alerts", Context.MODE_PRIVATE)

    @Synchronized
    fun alerts(): List<Alert> = try {
        val arr = JSONArray(prefs.getString(KEY_ALERTS, "[]"))
        (0 until arr.length()).map { Alert.from(arr.getJSONObject(it)) }
    } catch (e: Exception) {
        emptyList()
    }

    @Synchronized
    fun fired(): MutableSet<String> = readSet(KEY_FIRED)

    @Synchronized
    fun seenInside(): MutableSet<String> = readSet(KEY_SEEN)

    @Synchronized
    fun lastFixAt(): Long? = prefs.getLong(KEY_LAST_FIX, 0L).takeIf { it > 0 }

    /** Replaces the plan. Fired and seen ids of alerts no longer planned are forgotten. */
    @Synchronized
    fun replace(alertsJson: JSONArray) {
        val ids = (0 until alertsJson.length()).map { alertsJson.getJSONObject(it).getString("id") }.toSet()
        prefs.edit()
            .putString(KEY_ALERTS, alertsJson.toString())
            .putString(KEY_FIRED, JSONArray(readSet(KEY_FIRED).filter { it in ids }).toString())
            .putString(KEY_SEEN, JSONArray(readSet(KEY_SEEN).filter { it in ids }).toString())
            .apply()
    }

    @Synchronized
    fun markFired(id: String) = writeSet(KEY_FIRED, readSet(KEY_FIRED).apply { add(id) })

    @Synchronized
    fun markSeen(id: String) = writeSet(KEY_SEEN, readSet(KEY_SEEN).apply { add(id) })

    @Synchronized
    fun setLastFixAt(t: Long) = prefs.edit().putLong(KEY_LAST_FIX, t).apply()

    private fun readSet(key: String): MutableSet<String> = try {
        val arr = JSONArray(prefs.getString(key, "[]"))
        (0 until arr.length()).map { arr.getString(it) }.toMutableSet()
    } catch (e: Exception) {
        mutableSetOf()
    }

    private fun writeSet(key: String, set: Set<String>) = prefs.edit().putString(key, JSONArray(set.toList()).toString()).apply()

    companion object {
        private const val KEY_ALERTS = "alerts"
        private const val KEY_FIRED = "fired"
        private const val KEY_SEEN = "seen_inside"
        private const val KEY_LAST_FIX = "last_fix_at"
    }
}
