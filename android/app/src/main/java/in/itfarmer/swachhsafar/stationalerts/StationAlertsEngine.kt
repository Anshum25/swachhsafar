package `in`.itfarmer.swachhsafar.stationalerts

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import `in`.itfarmer.swachhsafar.MainActivity
import `in`.itfarmer.swachhsafar.R
import org.json.JSONArray

/**
 * Station alerts, app open or closed. The plan comes from JS (SwachhStationAlertsPlugin.sync); from then on:
 *  - StationAlertsService watches GPS while some alert's window is open and passes each fix to onLocation();
 *  - one alarm (AlertAlarmReceiver) wakes tick() at the next moment anything can change: a window opening, a
 *    previous halt's planned time (the timetable fallback), a check whether GPS has gone quiet;
 *  - every alert fires at most once (AlertStore.fired).
 */
object StationAlertsEngine {
    const val CHANNEL_ALERTS = "station_alerts"
    const val CHANNEL_SERVICE = "station_alerts_service"
    const val EXTRA_URL = "in.itfarmer.swachhsafar.ALERT_URL"
    private const val ALARM_REQUEST = 7301

    fun sync(context: Context, alerts: JSONArray) {
        val ctx = context.applicationContext
        AlertStore(ctx).replace(alerts)
        tick(ctx)
        ensureService(ctx)
    }

    /** Fires due timetable fallbacks, nudges the service and sets the next alarm. */
    @Synchronized
    fun tick(context: Context, now: Long = System.currentTimeMillis()) {
        val store = AlertStore(context)
        val alerts = store.alerts()
        val fired = store.fired()
        val lastFix = store.lastFixAt()
        for (a in AlertLogic.live(alerts, fired, now)) {
            if (AlertLogic.fallbackDue(a, lastFix, now)) fire(context, store, a)
        }
        StationAlertsService.current?.let { s -> Handler(Looper.getMainLooper()).post { s.reevaluate() } }
        reschedule(context, now)
    }

    @Synchronized
    fun onLocation(context: Context, lat: Double, lon: Double, accuracy: Float?, now: Long = System.currentTimeMillis()) {
        val store = AlertStore(context)
        if (accuracy == null || accuracy <= AlertLogic.MAX_FIX_ACCURACY_M) store.setLastFixAt(now)
        val seen = store.seenInside()
        for (a in AlertLogic.live(store.alerts(), store.fired(), now)) {
            if (!AlertLogic.watching(a, now)) continue
            val (fire, inside) = AlertLogic.onFix(a, a.id in seen, lat, lon, accuracy)
            if (inside && a.id !in seen) store.markSeen(a.id)
            if (fire) fire(context, store, a)
        }
    }

    fun live(context: Context, now: Long = System.currentTimeMillis()): List<Alert> {
        val store = AlertStore(context)
        return AlertLogic.live(store.alerts(), store.fired(), now)
    }

    fun watched(context: Context, now: Long = System.currentTimeMillis()) = live(context, now).filter { AlertLogic.watching(it, now) }

    /** The service runs while any alert is live (GPS only inside a window); started from the app, which is in front. */
    fun ensureService(context: Context) {
        val ctx = context.applicationContext
        val intent = Intent(ctx, StationAlertsService::class.java)
        if (live(ctx).isEmpty()) {
            ctx.stopService(intent)
            return
        }
        if (!hasLocation(ctx)) return
        try {
            ContextCompat.startForegroundService(ctx, intent)
        } catch (e: Exception) {
            // Background start refused (Android 12+): the alarms still carry the timetable fallback.
        }
    }

    private fun fire(context: Context, store: AlertStore, a: Alert) {
        if (a.id in store.fired()) return
        store.markFired(a.id)
        if (!canNotify(context)) return
        ensureChannels(context)
        val open = Intent(context, MainActivity::class.java)
            .putExtra(EXTRA_URL, a.url)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val tap = PendingIntent.getActivity(context, a.id.hashCode(), open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(context, CHANNEL_ALERTS)
            .setSmallIcon(R.drawable.ic_stat_station_alert)
            .setContentTitle(a.title)
            .setContentText(a.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(a.body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setAutoCancel(true)
            .setContentIntent(tap)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(a.id.hashCode(), n)
        } catch (e: SecurityException) {
            // Notification permission withdrawn in between.
        }
    }

    private fun reschedule(context: Context, now: Long) {
        val store = AlertStore(context)
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val pi = PendingIntent.getBroadcast(context, ALARM_REQUEST, Intent(context, AlertAlarmReceiver::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val at = AlertLogic.nextWake(store.alerts(), store.fired(), store.lastFixAt(), now)
        if (at == null) {
            am.cancel(pi)
            return
        }
        val exact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
        if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
        else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
    }

    fun canNotify(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    fun hasLocation(context: Context) =
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    fun hasBackgroundLocation(context: Context) = Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
        ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL_ALERTS, "Station alerts", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "One station before a garbage-collection or watering station"
            enableVibration(true)
        })
        nm.createNotificationChannel(NotificationChannel(CHANNEL_SERVICE, "Station alerts running", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Shown while the app watches the train's position for station alerts"
            setShowBadge(false)
        })
    }
}
