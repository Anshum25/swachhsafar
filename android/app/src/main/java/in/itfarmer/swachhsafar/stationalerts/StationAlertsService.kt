package `in`.itfarmer.swachhsafar.stationalerts

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import `in`.itfarmer.swachhsafar.MainActivity
import `in`.itfarmer.swachhsafar.R
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Foreground service (type location) that runs while any station alert is live. GPS is requested only while
 * some alert's window is open (StationAlertsEngine.watched); between windows the service holds nothing but its
 * notification, so it is not stopped and restarted from the background, which Android 12+ restricts.
 * Stops itself once no alert is live. START_STICKY: restarted after the system kills it.
 */
class StationAlertsService : Service() {
    private lateinit var fused: FusedLocationProviderClient
    private var updating = false
    private val handler = Handler(Looper.getMainLooper())
    private val recheck = Runnable { reevaluate() }

    private val callback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            for (loc in result.locations) {
                StationAlertsEngine.onLocation(applicationContext, loc.latitude, loc.longitude, if (loc.hasAccuracy()) loc.accuracy else null)
            }
            reevaluate()
        }
    }

    override fun onCreate() {
        super.onCreate()
        fused = LocationServices.getFusedLocationProviderClient(this)
        current = this
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        StationAlertsEngine.ensureChannels(this)
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0
        try {
            ServiceCompat.startForeground(this, ONGOING_ID, ongoing(), type)
        } catch (e: Exception) {
            stopSelf()
            return START_NOT_STICKY
        }
        reevaluate()
        return START_STICKY
    }

    /** GPS on or off for the current windows; the notification text; stop when nothing is left. */
    @SuppressLint("MissingPermission")
    fun reevaluate() {
        handler.removeCallbacks(recheck)
        val now = System.currentTimeMillis()
        if (StationAlertsEngine.live(this, now).isEmpty()) {
            stopUpdates()
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            stopSelf()
            return
        }
        val watch = StationAlertsEngine.watched(this, now).isNotEmpty() && StationAlertsEngine.hasLocation(this)
        if (watch && !updating) {
            val req = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 30_000L)
                .setMinUpdateIntervalMillis(15_000L)
                .setMinUpdateDistanceMeters(0f)
                .build()
            try {
                fused.requestLocationUpdates(req, callback, Looper.getMainLooper())
                updating = true
            } catch (e: SecurityException) {
                updating = false
            }
        } else if (!watch) {
            stopUpdates()
        }
        try {
            androidx.core.app.NotificationManagerCompat.from(this).notify(ONGOING_ID, ongoing())
        } catch (e: SecurityException) { /* no notification permission: the service still runs */ }
        handler.postDelayed(recheck, 60_000L) // windows open and close with time, not only with fixes
    }

    private fun stopUpdates() {
        if (updating) fused.removeLocationUpdates(callback)
        updating = false
    }

    private fun ongoing(): android.app.Notification {
        val now = System.currentTimeMillis()
        val watched = StationAlertsEngine.watched(this, now)
        val next = StationAlertsEngine.live(this, now).minByOrNull { it.fallbackAt ?: it.watchUntil }
        val text = when {
            watched.isNotEmpty() -> "Watching for ${watched.first().prevName}: ${watched.first().stationName} is next"
            next?.fallbackAt != null -> "Next: ${next.stationName}, alert near ${next.prevName} (about ${clock(next.fallbackAt)})"
            next != null -> "Next: ${next.stationName}, alert near ${next.prevName}"
            else -> "Station alerts"
        }
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        return NotificationCompat.Builder(this, StationAlertsEngine.CHANNEL_SERVICE)
            .setSmallIcon(R.drawable.ic_stat_station_alert)
            .setContentTitle("Station alerts on")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(open)
            .build()
    }

    override fun onDestroy() {
        handler.removeCallbacks(recheck)
        stopUpdates()
        if (current === this) current = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val ONGOING_ID = 7300
        @Volatile var current: StationAlertsService? = null

        private fun clock(ms: Long): String = SimpleDateFormat("HH:mm", Locale.US)
            .apply { timeZone = TimeZone.getTimeZone("Asia/Kolkata") }.format(Date(ms))
    }
}
